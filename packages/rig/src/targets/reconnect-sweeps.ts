/**
 * The sweeps on a reconnect and on the calls in a transition: the operations that a client carries to a new connection
 * (C012), the calls in each phase (C013), and the terminal events of a client with the WebSocket API (C014).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { createClient as createGraphqlClient } from "graphql-ws";
import PartySocket from "partysocket/ws";
import { Upload } from "tus-js-client";
import { WebSocket as UndiciWebSocket } from "undici";
import { WebSocketServer } from "ws";
import { grpcJsUnary, grpcUnaries, startGrpcPeer, type GrpcAnswer } from "./adapter-length-prefixed.ts";
import { rawSockets, type RawSocket } from "./adapter-socket-raw.ts";
import { envelope, stringValue } from "./connect-web.ts";
import { httpCallers, startRecorder } from "./http-callers.ts";
import { rejection } from "./http-sweeps.ts";
import { delivered, LATE_MS, lastConnection, withSessionOf } from "./life-sweeps.ts";
import { RETRY_MS, sessionClients, startSessionPeer, type SessionClient } from "./session-clients.ts";
import { sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { tick, until, waitAtMost } from "./until.ts";

/** The time in ms in which a client connects again or a call settles. */
const AGAIN_MS = 5_000;

// ---------------------------------------------------------------------------------------------------------------------
// C012: the operations of the new connection.

/** The clients that carry an operation to the next connection, and the frame that starts the operation on the wire. */
const CARRIES: Readonly<Record<string, RegExp>> = {
  "@supabase/phoenix": /phx_join/,
  "@supabase/realtime-js": /phx_join/,
  "graphql-ws": /"type":"subscribe"/,
  phoenix: /phx_join/,
  "socket.io-client": /^40/,
  viem: /eth_subscribe/,
};

/** The clients whose listeners share one operation: a removed listener ends no operation. */
const SHARED = ["@supabase/phoenix", "@supabase/realtime-js", "phoenix", "socket.io-client"];

/** This function cuts a session with one live listener and one removed listener, and gives what the next connection has. */
const carriedOver = (client: SessionClient, cut: boolean): Promise<readonly string[]> =>
  withSessionOf(
    client,
    async ({ peer, handle, events }) => {
      const [live, removed]: [unknown[], unknown[]] = [[], []];
      handle.on((value) => live.push(value));
      // No function of `@supabase/realtime-js` removes one listener.
      const off = client.package === "@supabase/realtime-js" ? undefined : handle.on((value) => removed.push(value));
      await delivered(peer, "first", () => live.length > 0 && (off === undefined || removed.length > 0));
      await off?.();
      await tick(50);
      const starts = CARRIES[client.package] ?? /$^/;
      if (cut) {
        lastConnection(peer).cut();
        await until("the next session", () => peer.connections.length > 1 && events.opened > (client.package === "viem" ? 0 : 1), AGAIN_MS);
        await waitAtMost(() => lastConnection(peer).frames.some((frame) => starts.test(frame)), AGAIN_MS);
        await tick(LATE_MS);
      }
      [live.length, removed.length] = [0, 0];
      lastConnection(peer).send("next");
      await waitAtMost(() => live.length > 0, LATE_MS);
      await tick(50);
      const started = lastConnection(peer).frames.filter((frame) => starts.test(frame)).length;
      return [`the live listener gets ${live.map(String).join(",") || "nothing"}`, `the removed listener gets ${removed.map(String).join(",") || "nothing"}`, `starts ${String(cut || SHARED.includes(client.package) ? started : started - 1)}`];
    },
    { retry: true },
  );

/** The values of a session with one live operation. */
const ONE_LIVE = ["the live listener gets next", "the removed listener gets nothing", "starts 1"];

/** This function gives the client `name` of the table of the sessions. */
function sessionOf(name: string): SessionClient {
  const client = sessionClients.find((one) => one.package === name);
  if (client === undefined) throw new Error(`The table of the sessions has no client "${name}".`);
  return client;
}

/** The app of `@stomp/stompjs` subscribes in `onConnect`, by its documentation. The client itself sends no old subscription. */
async function stompAgain(cut: boolean): Promise<readonly string[]> {
  const client = sessionOf("@stomp/stompjs");
  const peer = await startSessionPeer(client);
  const handle = client.make(`${peer.origin}/base/x`, { retry: true });
  let opened = 0;
  handle.onOpen(() => {
    opened += 1;
    handle.on(() => undefined);
    // The app of the first connection ends a second subscription.
    if (opened === 1) void handle.on(() => undefined)();
  });
  try {
    handle.start();
    await until("the first session", () => opened === 1, AGAIN_MS);
    if (cut) {
      lastConnection(peer).cut();
      await until("the next session", () => opened === 2, AGAIN_MS);
    }
    await tick(LATE_MS);
    const { frames } = lastConnection(peer);
    const count = (command: string): number => frames.filter((frame) => frame.startsWith(command)).length;
    return [`live subscriptions ${String(count("SUBSCRIBE") - count("UNSUBSCRIBE"))}`, `connects ${String(count("CONNECT"))}`];
  } finally {
    void Promise.resolve(handle.stop()).catch(() => undefined);
    await peer.close();
  }
}

/** This function sends a message with `partysocket` before the cut and one in the wait after it, and gives the frames of the last connection. */
const bufferedSend = (cut: boolean): Promise<readonly string[]> =>
  rawPeer(async (origin, peers) => {
    const socket = new PartySocket(origin, [], { WebSocket: UndiciWebSocket, minReconnectionDelay: RETRY_MS, maxReconnectionDelay: RETRY_MS });
    socket.addEventListener("error", () => undefined);
    try {
      await until("the first connection", () => socket.readyState === 1, AGAIN_MS);
      socket.send("before");
      await until("the first message", () => (peers[0]?.messages.length ?? 0) > 0, AGAIN_MS);
      if (cut) {
        peers[0]?.stream.destroy();
        await until("the end of the connection", () => socket.readyState !== 1, AGAIN_MS);
      }
      socket.send("after");
      await until("the last message", () => peers.at(-1)?.messages.includes("after") === true, AGAIN_MS);
      await tick(50);
      return [`the last connection has ${(peers.at(-1)?.messages ?? []).join(",")}`];
    } finally {
      socket.close();
    }
  });

/** One connection of the raw peer. */
interface RawConnection {
  readonly messages: string[];
  readonly stream: Duplex;
  close(code?: number, reason?: string): void;
}

/** This function runs `use` on a WebSocket peer that keeps the messages of each connection. A `hold` peer does not answer the handshake. */
async function rawPeer<T>(use: (origin: string, connections: readonly RawConnection[], requests: () => number) => Promise<T>, hold = false): Promise<T> {
  const connections: RawConnection[] = [];
  const streams = new Set<Duplex>();
  let requests = 0;
  const server = createServer();
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request: IncomingMessage, stream: Duplex, head: Buffer) => {
    requests += 1;
    streams.add(stream);
    stream.on("error", () => undefined);
    if (hold) return;
    sockets.handleUpgrade(request, stream, head, (socket) => {
      const messages: string[] = [];
      socket.on("error", () => undefined);
      socket.on("message", (data: Buffer) => messages.push(data.toString("utf8")));
      connections.push({ messages, stream, close: (code, reason) => socket.close(code, reason) });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await use(`ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/`, connections, () => requests);
  } finally {
    for (const stream of streams) stream.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** The bytes of the upload of a case. */
const UPLOAD = "abcdefghij";

/**
 * This function sends an upload of two chunks to a peer that cuts the connection at the second chunk. The peer stored
 * `stored` bytes of it. The function gives the requests, with the offset of each `PATCH`.
 */
async function resumedUpload(stored: number | undefined): Promise<readonly string[]> {
  const log: string[] = [];
  let [bytes, patches] = ["", 0];
  const answer = (request: IncomingMessage, response: ServerResponse, body: string): void => {
    const offset = String(request.headers["upload-offset"] ?? "");
    log.push(`${request.method ?? ""}${offset === "" ? "" : ` ${offset}`}`);
    const headers = { "tus-resumable": "1.0.0", location: "/files/1" };
    if (request.method === "HEAD") return void response.writeHead(200, { ...headers, "upload-offset": String(bytes.length), "upload-length": String(UPLOAD.length) }).end();
    if (request.method === "POST") return void response.writeHead(201, headers).end();
    patches += 1;
    if (patches === 2 && stored !== undefined) {
      bytes += body.slice(0, stored);
      return void request.socket.destroy();
    }
    bytes += body;
    response.writeHead(204, { ...headers, "upload-offset": String(bytes.length) }).end();
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => answer(request, response, Buffer.concat(chunks).toString("utf8")));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const endpoint = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/files`;
    await new Promise<void>((resolve, reject) => {
      new Upload(Buffer.from(UPLOAD), { endpoint, chunkSize: 5, retryDelays: [RETRY_MS], onSuccess: () => resolve(), onError: reject }).start();
    });
    return [`stored ${bytes}`, log.join(", ")];
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** This function makes one call of `name` on a peer whose first replies are 503. It gives the count of the requests, and tells if they are equal. */
async function retriedRequest(name: string, failures: number): Promise<readonly string[]> {
  const caller = httpCallers.find((one) => one.package === name);
  if (caller === undefined) throw new Error(`The table of the HTTP callers has no client "${name}".`);
  let count = 0;
  const peer = await startRecorder(() => ((count += 1) <= failures ? { status: 503, headers: {}, body: "" } : caller.reply));
  try {
    const failed = await rejection(() => caller.call({ base: `${peer.origin}/base/x`, value: "rig", attempts: 3 }));
    const forms = new Set(peer.requests.map((one) => `${one.method} ${one.url} ${one.body}`));
    return [failed === undefined ? "resolves" : "rejects", `requests ${String(peer.requests.length)}`, `forms ${String(forms.size)}`];
  } finally {
    await peer.close();
  }
}

/** The gRPC reply with the message a. */
const REPLY: GrpcAnswer = { body: envelope(0, stringValue("a")).bytes };

/** This function cuts a session after a call that ended, and makes a second call. It gives the calls that the peer got. */
async function callsAfterCut(one: (typeof grpcUnaries)[number], cut: boolean): Promise<readonly string[]> {
  const peer = await startGrpcPeer(() => REPLY);
  const client = one.connect(peer.authority);
  try {
    await client.call({ value: "first" });
    if (cut) {
      peer.cut();
      await until("the end of the session", () => peer.sessions() === 0, AGAIN_MS);
      await tick(50);
    }
    await client.call({ value: "second" });
    await tick(LATE_MS);
    return [`calls ${peer.calls.map((call) => Buffer.from(call.body).toString("latin1").slice(7)).join(",")}`];
  } finally {
    client.close();
    await peer.stop();
  }
}

/** The targets of C012: the new connection has each live operation one time, and no operation that ended. */
export const carriedOperationTargets: readonly ValueTarget[] = [
  ...Object.keys(CARRIES).map((name) =>
    sweepTarget(name, "carried-operations", [
      { dims: { operation: "subscribe", phase: "open" }, detail: "control: the first connection has one live operation", control: true, expected: ONE_LIVE, call: () => carriedOver(sessionOf(name), false) },
      { dims: { operation: "subscribe", phase: "open" }, detail: "the next connection after a cut", expected: ONE_LIVE, call: () => carriedOver(sessionOf(name), true) },
    ]),
  ),
  sweepTarget("@stomp/stompjs", "carried-operations", [
    { dims: { operation: "subscribe", phase: "open" }, detail: "control: the first connection", control: true, expected: ["live subscriptions 1", "connects 1"], call: () => stompAgain(false) },
    { dims: { operation: "unsubscribe", phase: "open" }, detail: "the next connection after a cut", expected: ["live subscriptions 1", "connects 1"], call: () => stompAgain(true) },
  ]),
  sweepTarget("partysocket", "carried-operations", [
    { dims: { operation: "buffered send", phase: "open" }, detail: "control: two messages on one connection", control: true, expected: ["the last connection has before,after"], call: () => bufferedSend(false) },
    { dims: { operation: "buffered send", phase: "backoff" }, detail: "a message in the wait after a cut", expected: ["the last connection has after"], call: () => bufferedSend(true) },
  ]),
  sweepTarget("tus-js-client", "carried-operations", [
    { detail: "control: an upload with no cut", control: true, expected: [`stored ${UPLOAD}`, "POST, PATCH 0, PATCH 5"], call: () => resumedUpload(undefined) },
    ...[0, 3, 5].map((stored): SweepCase => ({
      dims: { operation: "resume id", phase: "open" },
      detail: `the peer keeps ${String(stored)} bytes of the cut chunk`,
      expected: [`stored ${UPLOAD}`, stored === 5 ? "POST, PATCH 0, PATCH 5, HEAD" : `POST, PATCH 0, PATCH 5, HEAD, PATCH ${String(5 + stored)}`],
      call: () => resumedUpload(stored),
    })),
  ]),
  ...["@aws-sdk/client-s3", "aws4fetch"].map((name) =>
    sweepTarget(name, "carried-operations", [
      { detail: "control: the first reply is a success", control: true, expected: ["resolves", "requests 1", "forms 1"], call: () => retriedRequest(name, 0) },
      { dims: { operation: "buffered send", phase: "backoff" }, detail: "the first reply is a 503", expected: ["resolves", "requests 2", "forms 1"], call: () => retriedRequest(name, 1) },
    ]),
  ),
  ...grpcUnaries.map((one) =>
    sweepTarget(one.package, "carried-operations", [
      { detail: "control: two calls on one session", control: true, expected: ["calls first,second"], call: () => callsAfterCut(one, false) },
      { dims: { operation: "publish QoS 1/2", phase: "open" }, detail: "the session ends between two calls", expected: ["calls first,second"], call: () => callsAfterCut(one, true) },
    ]),
  ),
];

// ---------------------------------------------------------------------------------------------------------------------
// C013: a call in each phase.

/** This function makes the calls `steps` on `@grpc/grpc-js`, and gives the end of each one. */
async function grpcSteps(steps: readonly ("call" | "abort" | "cut" | "close")[]): Promise<readonly string[]> {
  const peer = await startGrpcPeer((call) => (Buffer.from(call.body).includes("wait") ? undefined : REPLY));
  const client = grpcJsUnary.connect(peer.authority);
  const text = async (run: () => Promise<unknown>): Promise<string> => ((await rejection(run)) === undefined ? "resolves" : "rejects");
  const ends: string[] = [];
  try {
    for (const step of steps) {
      if (step === "call") ends.push(await text(async () => client.call()));
      if (step === "close") client.close();
      if (step === "cut" || step === "abort") {
        const controller = new AbortController();
        const before = peer.calls.length;
        const end = text(async () => client.call({ value: "wait", signal: controller.signal }));
        await until("the call", () => peer.calls.length > before, AGAIN_MS);
        if (step === "cut") peer.cut();
        else controller.abort();
        ends.push(await end);
      }
    }
    return [ends.join(","), `calls ${String(peer.calls.length)}`];
  } finally {
    client.close();
    await peer.stop();
  }
}

/** This function makes a graphql-ws client on a peer, and gives the events of two subscriptions and the live operations of the peer. */
async function graphqlSteps(steps: (client: ReturnType<typeof createGraphqlClient>, subscribe: (name: string) => () => void, sent: () => void) => Promise<void>): Promise<readonly string[]> {
  const peer = await startSessionPeer(sessionOf("graphql-ws"));
  const client = createGraphqlClient({ url: peer.origin.replace("http", "ws"), webSocketImpl: UndiciWebSocket, retryAttempts: 0, lazyCloseTimeout: 0 });
  const events: string[] = [];
  const subscribe = (name: string): (() => void) =>
    client.subscribe({ query: "subscription { a }" }, { next: () => events.push(`${name} next`), error: () => events.push(`${name} error`), complete: () => events.push(`${name} complete`) });
  try {
    await steps(client, subscribe, () => lastConnection(peer).send("x"));
    await tick(LATE_MS);
    return [events.join(", ") || "no event", `connections ${String(peer.connections.filter((one) => one.open()).length)}`];
  } finally {
    void Promise.resolve(client.dispose()).catch(() => undefined);
    await peer.close();
  }
}

/** The wait in ms in which a subscription gets to the peer. */
const SETTLE_MS = 150;

/** The targets of C013: each call in each phase gives the result of the lifecycle. */
export const phaseCallTargets: readonly ValueTarget[] = [
  sweepTarget("@grpc/grpc-js", "call-phases", [
    { dims: { call: "send", phase: "open" }, detail: "control: call, call", control: true, expected: ["resolves,resolves", "calls 2"], call: () => grpcSteps(["call", "call"]) },
    { dims: { call: "abort", phase: "stream" }, detail: "abort of a call, call", expected: ["rejects,resolves", "calls 2"], call: () => grpcSteps(["abort", "call"]) },
    { dims: { call: "peer transport close", phase: "stream" }, detail: "cut in a call, call", expected: ["rejects,resolves", "calls 2"], call: () => grpcSteps(["cut", "call"]) },
    { dims: { call: "peer transport close", phase: "stream" }, detail: "call, cut in a call, cut in a call, call", expected: ["resolves,rejects,rejects,resolves", "calls 4"], call: () => grpcSteps(["call", "cut", "cut", "call"]) },
    { dims: { call: "send", phase: "after-close" }, detail: "close, call", expected: ["rejects", "calls 0"], call: () => grpcSteps(["close", "call"]) },
    { dims: { call: "close", phase: "after-close" }, detail: "call, close, close, call", expected: ["resolves,rejects", "calls 1"], call: () => grpcSteps(["call", "close", "close", "call"]) },
  ]),
  sweepTarget("graphql-ws", "call-phases", [
    {
      dims: { call: "subscribe", phase: "open" },
      detail: "control: subscribe, message",
      control: true,
      expected: ["a next", "connections 1"],
      call: () => graphqlSteps(async (_client, subscribe, send) => (subscribe("a"), await tick(SETTLE_MS), send())),
    },
    {
      dims: { call: "subscribe", phase: "connecting" },
      detail: "subscribe and unsubscribe in one turn",
      expected: ["a complete", "connections 0"],
      call: () => graphqlSteps(async (_client, subscribe) => void subscribe("a")()),
    },
    {
      dims: { call: "subscribe", phase: "connecting" },
      detail: "two subscribes while connecting, unsubscribe of the first one, message",
      expected: ["a complete, b next", "connections 1"],
      call: () =>
        graphqlSteps(async (_client, subscribe, send) => {
          const end = subscribe("a");
          subscribe("b");
          end();
          await tick(SETTLE_MS);
          send();
        }),
    },
    {
      dims: { call: "subscribe", phase: "closing" },
      detail: "subscribe, unsubscribe, subscribe at once, message",
      expected: ["a next, a complete, b next", "connections 1"],
      call: () =>
        graphqlSteps(async (_client, subscribe, send) => {
          const end = subscribe("a");
          await tick(SETTLE_MS);
          send();
          await tick(SETTLE_MS);
          end();
          subscribe("b");
          await tick(SETTLE_MS);
          send();
        }),
    },
    {
      dims: { call: "close", phase: "open" },
      detail: "subscribe, dispose",
      expected: ["a complete", "connections 0"],
      call: () =>
        graphqlSteps(async (client, subscribe) => {
          subscribe("a");
          await tick(SETTLE_MS);
          await client.dispose();
        }),
    },
    {
      dims: { call: "peer transport close", phase: "open" },
      detail: "subscribe, terminate",
      expected: ["a error", "connections 0"],
      call: () =>
        graphqlSteps(async (client, subscribe) => {
          subscribe("a");
          await tick(SETTLE_MS);
          client.terminate();
        }),
    },
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// C014: the terminal events of the WebSocket API.

/** One script of the end of a connection. */
interface EndScript {
  readonly detail: string;
  readonly case: string;
  readonly hold?: boolean;
  /** The script runs after the open event, or after the request when the peer holds the handshake. */
  readonly end: (socket: RawSocket, peer: RawConnection | undefined) => void;
}

/** The scripts of C014. */
const endScripts: readonly EndScript[] = [
  { detail: "the app calls close() while the socket connects", case: "close() while connecting", hold: true, end: (socket) => socket.close() },
  { detail: "the app calls close() on an open socket", case: "empty reason", end: (socket) => socket.close() },
  { detail: "the peer closes with the code 4000 and a reason", case: "empty reason", end: (_socket, peer) => peer?.close(4000, "bye") },
  { detail: "the peer closes with no code", case: "empty reason", end: (_socket, peer) => peer?.close() },
  { detail: "the peer cuts the connection", case: "unclean close", end: (_socket, peer) => void peer?.stream.destroy() },
];

/** This function runs `script` on a socket of `make`, and gives its events in order. */
const endEvents = (make: (url: string) => RawSocket, script: EndScript): Promise<readonly string[]> =>
  rawPeer(async (origin, connections, requests) => {
    const events: string[] = [];
    const socket = make(origin);
    socket.onopen = () => events.push("open");
    socket.onerror = () => events.push("error");
    socket.onclose = (event: { readonly code: number; readonly reason: string; readonly wasClean: boolean }) => events.push(`close ${String(event.code)} ${JSON.stringify(event.reason)} ${event.wasClean ? "clean" : "unclean"}`);
    if (script.hold === true) await until("the request of the handshake", () => requests() > 0, AGAIN_MS);
    else await until("the open event", () => events.includes("open") && connections.length > 0, AGAIN_MS);
    script.end(socket, connections[0]);
    await waitAtMost(() => events.some((one) => one.startsWith("close")), AGAIN_MS);
    await tick(50);
    return events;
  }, script.hold);

/** The `WebSocket` of Node.js, the reference of C014. */
const nativeSocket = (url: string): RawSocket => new WebSocket(url) as unknown as RawSocket;

/** This function gives the first difference between the events of `make` and the events of the reference. */
async function endDifference(make: (url: string) => RawSocket, script: EndScript): Promise<readonly string[]> {
  const [own, native] = [await endEvents(make, script), await endEvents(nativeSocket, script)];
  const text = own.join(", ");
  return [text === native.join(", ") ? "the events of the native WebSocket" : `${text}, and the native WebSocket gives ${native.join(", ")}`];
}

/** The targets of C014: the terminal events of each client with the WebSocket API are the events of the native `WebSocket`. */
export const terminalEventTargets: readonly ValueTarget[] = ["faye-websocket", "undici", "websocket", "ws"].map((name) => {
  const make = rawSockets[name];
  if (make === undefined) throw new Error(`The table of the raw sockets has no client "${name}".`);
  return sweepTarget(name, "native-events", [
    { detail: "control: the socket opens", control: true, expected: ["open"], call: () => rawPeer(async (origin) => {
      const socket = make(origin);
      await until("the open socket", () => socket.readyState === 1, AGAIN_MS);
      socket.close();
      return ["open"];
    }) },
    ...endScripts.map((script): SweepCase => ({ dims: { case: script.case, runtime: "node" }, detail: script.detail, expected: ["the events of the native WebSocket"], call: () => endDifference(make, script) })),
  ]);
});
