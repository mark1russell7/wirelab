/**
 * The sweeps on the options of a call: an option acts on its own call only, and in each form of the call (C042). Each
 * case makes three calls on one client: a plain call, a call with an option, and a plain call again. A client with no
 * option for one call has three clients in the case.
 */
import { createRequire } from "node:module";
import { createServer } from "node:http";
import type { AddressInfo, Socket as NetSocket } from "node:net";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createConnectTransport as createNodeTransport } from "@connectrpc/connect-node";
import { createConnectTransport as createWebTransport } from "@connectrpc/connect-web";
import { fromBinary } from "@bufbuild/protobuf";
import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import { Client as GrpcClient, credentials, Metadata, type CallOptions, type ServiceError } from "@grpc/grpc-js";
import { GrpcWebFetchTransport } from "@protobuf-ts/grpcweb-transport";
import { Client as StompClient } from "@stomp/stompjs";
import { RealtimeClient, type WebSocketLikeConstructor } from "@supabase/realtime-js";
import { PostgrestClient } from "@supabase/postgrest-js";
import { Client as UrqlClient, fetchExchange } from "@urql/core";
import { createBirpc } from "birpc";
import { Socket as EngineSocket } from "engine.io-client";
import { FetchRequest } from "ethers";
import { createClient as createHttpClient } from "graphql-http";
import { createClient as createGraphqlClient } from "graphql-ws";
import { M3U8Parser, PlaylistLevelType } from "hls.js";
import { HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { connect as mqttConnect } from "mqtt";
import mqttPacket from "mqtt-packet";
import { Socket as PhoenixSocket } from "phoenix";
import { webSocket, type WebSocketSubjectConfig } from "rxjs/webSocket";
import { io } from "socket.io-client";
import SockJS from "sockjs-client";
import { Upload } from "tus-js-client";
import { fetch as undiciFetch, Request as UndiciRequest, request as undiciRequest } from "undici";
import { createClient as createViemClient, http } from "viem";
import websocketNode from "websocket";
import { WebSocketServer, WebSocket as WsSocket } from "ws";
import { amplifyCall } from "./adapter-http.ts";
import { ENGINE_OPEN, supabasePhoenix } from "./adapter-json-ws.ts";
import { startGrpcPeer } from "./adapter-length-prefixed.ts";
import { envelope, stringValue, unaryClient } from "./connect-web.ts";
import { withPushes } from "./frame-sweeps.ts";
import { fieldValues, httpCallers, jsonReply, oneSpan, QUERY, startRecorder, type PeerReply, type RecordedRequest } from "./http-callers.ts";
import { unaryMethod } from "./protobuf-ts-grpcweb.ts";
import { Pusher } from "./memory-pusher.ts";
import { jsonText, suiteEntry, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { until, waitAtMost } from "./until.ts";

/** The time in ms in which a client opens a session or gets a reply. */
const OPEN_MS = 4_000;

/** One opening handshake that a peer got, and the frames after it. */
export interface Opened {
  readonly url: string;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  readonly frames: { readonly text: string; readonly binary: boolean }[];
  /** This function ends the connection with no close frame. */
  cut(): void;
}

/**
 * This function runs `use` on a WebSocket peer that keeps each handshake and each frame. The peer sends `greet` first.
 * The function `answer` gives the reply to each frame.
 */
export async function onSockets<T>(use: (origin: string, opened: readonly Opened[]) => Promise<T>, greet?: string, answer?: (frame: Buffer) => string | Uint8Array | undefined): Promise<T> {
  const opened: Opened[] = [];
  const sockets = new Set<NetSocket>();
  const server = createServer((_request, response) => response.end("{}"));
  const webSockets = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => [...protocols][0] ?? false });
  server.on("upgrade", (request, socket: NetSocket, head) => {
    sockets.add(socket);
    webSockets.handleUpgrade(request, socket, head, (accept) => {
      const one: Opened = { url: request.url ?? "", headers: request.headers, frames: [], cut: () => void socket.destroy() };
      opened.push(one);
      accept.on("error", () => undefined);
      accept.on("message", (data: Buffer, binary) => {
        one.frames.push({ text: data.toString("latin1"), binary });
        const reply = answer?.(data);
        if (reply !== undefined) accept.send(reply);
      });
      if (greet !== undefined) accept.send(greet);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await use(`ws://127.0.0.1:${String((server.address() as AddressInfo).port)}`, opened);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** One call of a case. The value `true` gives the call with the option. */
type Call = (option: boolean) => unknown;

/** This function makes a plain call, a call with the option, and a plain call again on a peer with the reply `reply`. */
async function threeRequests(reply: PeerReply, make: (origin: string) => Call, read: (request: RecordedRequest) => string): Promise<readonly string[]> {
  const peer = await startRecorder(reply);
  try {
    const call = make(peer.origin);
    for (const option of [false, true, false]) await call(option);
    return peer.requests.map(read);
  } finally {
    await peer.close();
  }
}

/** The name of the header of the option. */
const HEADER = "x-rig";

/** This function gives the header of the option of one request. */
const headerOf = (request: RecordedRequest): string => fieldValues(request, HEADER).join(",") || "none";

/** This function gives the headers of a call. */
const headersOf = (option: boolean): Readonly<Record<string, string>> => (option ? { [HEADER]: "1" } : {});

/** This function gives the reply of the HTTP caller `name`. */
const replyOf = (name: string): PeerReply => httpCallers.find((one) => one.package === name)?.reply ?? jsonReply({});

/** This function gives the case of one option between two plain calls. */
const between = (what: string, plain: string, own: string, call: () => Promise<readonly string[]>, form = "options object", option = "variables"): SweepCase => ({ dims: { form, option }, detail: `${what}: a call with it between two calls without it`, expected: [plain, own, plain], call });

/** This function gives the case of a header between two plain calls. */
const header = (name: string, make: (origin: string) => Call): SweepCase => between("a header", "none", "1", () => threeRequests(replyOf(name), make, headerOf));

/** This function gives the control of each target: the wire has the same value for two calls with no option. */
const plainControl = (call: () => Promise<readonly string[]>, plain: string): SweepCase => ({ detail: "control: the first call has no option", control: true, expected: [plain], call: async () => [(await call())[0] ?? "no call"] });

/** This function gives the target of one case and of its control. */
const target = (name: string, one: SweepCase, ...more: readonly SweepCase[]): ValueTarget => sweepTarget(name, "call-options", [plainControl(one.call as () => Promise<readonly string[]>, one.expected[0] ?? ""), one, ...more]);

/** The parts of `@apollo/client` that the case uses. */
interface Apollo {
  readonly ApolloClient: new (options: object) => { query(options: object): Promise<unknown> };
  readonly InMemoryCache: new () => object;
  readonly HttpLink: new (options: object) => object;
  readonly gql: (text: string) => object;
}

/** This function makes an S3 client on `endpoint`. */
export const s3Client = (endpoint: string): S3Client => new S3Client({ endpoint, forcePathStyle: true, region: "us-east-1", maxAttempts: 1, credentials: { accessKeyId: "id", secretAccessKey: "secret" } });

/** The targets of the clients with one HTTP request for each call. */
const httpTargets: readonly ValueTarget[] = [
  target(
    "@apollo/client",
    header("@apollo/client", (uri) => {
      const { ApolloClient, HttpLink, InMemoryCache, gql } = createRequire(suiteEntry)("@apollo/client") as Apollo;
      const client = new ApolloClient({ cache: new InMemoryCache(), link: new HttpLink({ uri }) });
      return (option) => client.query({ query: gql(QUERY), fetchPolicy: "no-cache", ...(option ? { context: { headers: headersOf(true) } } : {}) });
    }),
  ),
  target(
    "@aws-sdk/client-s3",
    between("a range", "none", "bytes=0-1", () =>
      threeRequests(
        { status: 200, headers: {}, body: "" },
        (origin) => {
          const client = s3Client(origin);
          return async (option) => {
            await client.send(new GetObjectCommand({ Bucket: "rig", Key: "a", ...(option ? { Range: "bytes=0-1" } : {}) }));
          };
        },
        (request) => fieldValues(request, "range").join(",") || "none",
      ),
    ),
  ),
  ...(
    [
      ["@connectrpc/connect-node", (baseUrl: string) => createNodeTransport({ baseUrl, httpVersion: "1.1", useBinaryFormat: true })],
      ["@connectrpc/connect-web", (baseUrl: string) => createWebTransport({ baseUrl, useBinaryFormat: true })],
    ] as const
  ).map(([name, transport]) => {
    const calls = (origin: string): ((options: object) => unknown) => {
      const client = unaryClient(transport(origin));
      return (options) => client.unary({ value: "x" }, options);
    };
    return target(
      name,
      header(name, (origin) => {
        const call = calls(origin);
        return (option) => call({ headers: headersOf(option) });
      }),
      between("a time-out", "none", "2000", () => threeRequests(replyOf(name), (origin) => {
        const call = calls(origin);
        return (option) => call(option ? { timeoutMs: 2_000 } : {});
      }, (request) => fieldValues(request, "connect-timeout-ms").join(",") || "none"), "options object", "timeout"),
    );
  }),
  target(
    "@opentelemetry/exporter-trace-otlp-proto",
    header("@opentelemetry/exporter-trace-otlp-proto", (url) => async (option) => {
      const exporter = new OTLPTraceExporter({ url, headers: headersOf(option) });
      await new Promise((resolve) => exporter.export([oneSpan("rig")], resolve));
      await exporter.shutdown();
    }),
  ),
  target(
    "@protobuf-ts/grpcweb-transport",
    header("@protobuf-ts/grpcweb-transport", (baseUrl) => {
      const transport = new GrpcWebFetchTransport({ baseUrl, format: "binary" });
      return (option) => transport.unary(unaryMethod, { value: "x" } as never, transport.mergeOptions(option ? { meta: headersOf(true) } : {})).response;
    }),
    between("a time-out", "none", "a time", () =>
      threeRequests(
        replyOf("@protobuf-ts/grpcweb-transport"),
        (baseUrl) => {
          const transport = new GrpcWebFetchTransport({ baseUrl, format: "binary" });
          return (option) => transport.unary(unaryMethod, { value: "x" } as never, transport.mergeOptions(option ? { timeout: 2_000 } : {})).response;
        },
        (request) => (fieldValues(request, "grpc-timeout").length === 0 ? "none" : "a time"),
      ), "options object", "timeout"),
  ),
  target(
    "@supabase/postgrest-js",
    header("@supabase/postgrest-js", (url) => {
      const client = new PostgrestClient(url, { retry: false });
      return (option) => (option ? client.from("a").select().setHeader(HEADER, "1") : client.from("a").select());
    }),
    between("a count", "GET none", "GET count=exact", () =>
      threeRequests(
        replyOf("@supabase/postgrest-js"),
        (url) => {
          const client = new PostgrestClient(url, { retry: false });
          return (option) => client.from("a").select("*", option ? { count: "exact" } : {});
        },
        (request) => `${request.method} ${fieldValues(request, "prefer").join(",") || "none"}`,
      ),
    ),
  ),
  target(
    "@urql/core",
    header("@urql/core", (url) => {
      const client = new UrqlClient({ url, exchanges: [fetchExchange], preferGetMethod: false });
      return (option) => client.query(QUERY, {}, option ? { fetchOptions: { headers: headersOf(true) } } : {}).toPromise();
    }),
    between("the preference for GET", "POST", "GET", () =>
      threeRequests(
        replyOf("@urql/core"),
        (url) => {
          const client = new UrqlClient({ url, exchanges: [fetchExchange], preferGetMethod: false });
          return (option) => client.query(QUERY, {}, option ? { preferGetMethod: "force" } : {}).toPromise();
        },
        ({ method }) => method,
      ), "options object", "method"),
  ),
  target(
    "@aws-amplify/api-graphql",
    header("graphql-http", (base) => (option) => amplifyCall({ base, ...(option ? { headers: headersOf(true) } : {}) })),
  ),
  target(
    "ethers",
    header("ethers", (url) => {
      const first = new FetchRequest(url);
      return (option) => {
        // A copy of a request is a request of its own.
        const call = first.clone();
        if (option) call.setHeader(HEADER, "1");
        return call.send();
      };
    }),
  ),
  target(
    "graphql-http",
    between("the variables", "none", '{"v":1}', () =>
      threeRequests(
        replyOf("graphql-http"),
        (url) => {
          const client = createHttpClient({ url });
          return (option) => new Promise<void>((resolve, reject) => void client.subscribe({ query: QUERY, ...(option ? { variables: { v: 1 } } : {}) }, { next: () => undefined, error: reject, complete: resolve }));
        },
        ({ body }) => jsonText((JSON.parse(body) as { readonly variables?: unknown }).variables).replace("undefined", "none"),
      ),
    ),
  ),
  target(
    "tus-js-client",
    header("tus-js-client", (endpoint) => (option) => new Promise<void>((resolve, reject) => new Upload(Buffer.from("rig"), { endpoint, retryDelays: null, uploadDataDuringCreation: true, ...(option ? { headers: headersOf(true) } : {}), onSuccess: () => resolve(), onError: reject }).start())),
  ),
  target(
    "undici",
    header("undici", (url) => async (option) => {
      await (await undiciRequest(url, { headers: headersOf(option) })).body.text();
    }),
    ...(["options object", "Request input"] as const).map((form): SweepCase => ({
      dims: { form, option: "method" },
      detail: `fetch with the method, the body and a header in the form "${form}"`,
      expected: ["PUT b 1"],
      call: async () => {
        const peer = await startRecorder({ status: 200, headers: {}, body: "" });
        const init = { method: "PUT", body: "b", headers: headersOf(true) };
        try {
          await (await undiciFetch(form === "Request input" ? new UndiciRequest(peer.origin, init) : peer.origin, form === "Request input" ? {} : init)).text();
          return peer.requests.map((one) => `${one.method} ${one.body} ${headerOf(one)}`);
        } finally {
          await peer.close();
        }
      },
    })),
  ),
  target(
    "viem",
    header("viem", (url) => (option) => createViemClient({ transport: http(url, { retryCount: 0, ...(option ? { fetchOptions: { headers: headersOf(true) } } : {}) }) }).request({ method: "eth_chainId" })),
  ),
];

/** This function gives the case and the control of a client of sockets: `run` gives the value of three calls. */
const socketTarget = (name: string, what: string, plain: string, own: string, run: () => Promise<readonly string[]>, ...more: readonly SweepCase[]): ValueTarget => target(name, between(what, plain, own, run), ...more);

/** This function opens three sockets, the second one with a header, and gives the header of each handshake. */
const threeHandshakes = (open: (origin: string, option: boolean) => () => void, greet?: string, read: (opened: Opened) => string = ({ headers }) => String(headers[HEADER] ?? "none")): Promise<readonly string[]> =>
  onSockets(async (origin, opened) => {
    for (const [index, option] of [false, true, false].entries()) {
      const close = open(origin, option);
      await until("the handshake", () => opened.length > index, OPEN_MS);
      close();
    }
    return opened.map(read);
  }, greet);

/** The part of `faye-websocket` that the case uses. The package has no declarations. */
const faye = createRequire(import.meta.url)("faye-websocket") as { readonly Client: new (url: string, protocols: readonly string[], options: object) => { close(): void } };

/** The class of a client of the package `websocket`. */
const { w3cwebsocket: W3C } = websocketNode;

/** The class `Socket` of the two Phoenix packages. */
type PhoenixClass = (typeof supabasePhoenix)["Socket"];

/** This function gives the payload of the join of three channels. The second one has parameters. */
const phoenixJoins = (Socket: PhoenixClass): Promise<readonly string[]> =>
  onSockets(async (origin, opened) => {
    const socket = new Socket(`${origin}/socket`, { transport: WsSocket });
    socket.connect();
    socket.channel("a", {}).join();
    socket.channel("b", { a: 1 }).join();
    socket.channel("c", {}).join();
    await until("the joins", () => (opened[0]?.frames.length ?? 0) > 2, OPEN_MS);
    socket.disconnect();
    return (opened[0]?.frames ?? []).map(({ text }) => jsonText((JSON.parse(text) as readonly unknown[])[4]));
  });

/** This function gives the arguments of three calls of a `birpc` function. The second one is an event. */
async function birpcCalls(): Promise<readonly string[]> {
  const frames: string[] = [];
  let answer: ((data: unknown) => void) | undefined;
  const client = createBirpc<{ a(value?: number): unknown }>({} as never, {
    post: (data) => {
      const { i, o } = data as { readonly i?: string; readonly o?: unknown };
      frames.push(`${i === undefined ? "event" : "request"} ${jsonText((data as { readonly a?: unknown }).a)} ${jsonText(o)}`);
      if (i !== undefined) queueMicrotask(() => answer?.({ t: "s", i, r: 1 }));
    },
    on: (run) => (answer = run),
  });
  await client.a();
  await client.$callEvent("a", 1);
  await client.a();
  return frames;
}

/** This function gives the flags of the PUBLISH packets of three calls. The second one has options. */
const mqttPublishes = (): Promise<readonly string[]> => {
  const flags: string[] = [];
  const parser = mqttPacket.parser({ protocolVersion: 4 });
  let reply: ((packet: mqttPacket.Packet) => void) | undefined;
  parser.on("packet", (packet) => {
    if (packet.cmd === "connect") reply?.({ cmd: "connack", returnCode: 0, sessionPresent: false } as mqttPacket.Packet);
    if (packet.cmd !== "publish") return;
    flags.push(`qos ${String(packet.qos)} retain ${String(packet.retain)}`);
    if (packet.qos === 1) reply?.({ cmd: "puback", messageId: packet.messageId } as mqttPacket.Packet);
  });
  return withPushes(
    {
      answer: (frame, out) => {
        reply = (packet) => out.send(mqttPacket.generate(packet));
        parser.parse(frame);
      },
    },
    async (peer) => {
      const client = mqttConnect(peer.wsOrigin, { reconnectPeriod: 0 });
      await new Promise<void>((resolve) => client.publish("a", "1", () => resolve()));
      await new Promise<void>((resolve) => client.publish("a", "1", { qos: 1, retain: true }, () => resolve()));
      await client.publishAsync("a", "1");
      await waitAtMost(() => flags.length > 2, OPEN_MS);
      client.end(true);
      return flags;
    },
  );
};

/** This function gives the parameters of three authorizations of Pusher. The second client has a parameter. */
async function pusherParams(): Promise<readonly string[]> {
  const endpoint = await startRecorder({ status: 200, headers: {}, body: '{"auth":"rig-key:a"}' });
  try {
    await onSockets(async (origin) => {
      const { hostname, port } = new URL(origin);
      for (const [index, option] of [false, true, false].entries()) {
        const client = new Pusher("rig-key", { cluster: "mt1", wsHost: hostname, wsPort: Number(port), forceTLS: false, enabledTransports: ["ws"], enableStats: false, channelAuthorization: { transport: "ajax", endpoint: `${endpoint.origin}/auth`, ...(option ? { params: { a: "1" } } : {}) } });
        client.subscribe("private-a");
        await until("the authorization", () => endpoint.requests.length > index, OPEN_MS);
        client.disconnect();
      }
    }, JSON.stringify({ event: "pusher:connection_established", data: '{"socket_id":"1.1","activity_timeout":120}' }));
    return endpoint.requests.map(({ body }) => new URLSearchParams(body).get("a") ?? "none");
  } finally {
    await endpoint.close();
  }
}

/** This function gives the frames of three `rxjs` subjects. The second one has a serializer. */
const rxjsFrames = (): Promise<readonly string[]> =>
  onSockets(async (url, opened) => {
    for (const [index, option] of [false, true, false].entries()) {
      const config: WebSocketSubjectConfig<unknown> = { url, WebSocketCtor: WsSocket as unknown as typeof WebSocket, ...(option ? { serializer: () => "own" } : {}) };
      const subject = webSocket(config);
      const live = subject.subscribe();
      subject.next({ a: 1 });
      await until("the frame", () => opened[index]?.frames.length === 1, OPEN_MS);
      live.unsubscribe();
    }
    return opened.map(({ frames }) => frames[0]?.text ?? "none");
  });

/** This function gives the end of three emits of `socket.io-client` with no answer. The second one has a time-out. */
const emits = (options: object): Promise<readonly string[]> =>
  withPushes(
    {
      greet: (out) => out.send(ENGINE_OPEN),
      answer: (frame, out) => {
        if (frame.toString("utf8").startsWith("40")) out.send('40{"sid":"rig"}');
      },
    },
    async (peer) => {
      const client = io(peer.origin, { transports: ["websocket"], reconnection: false, forceNew: true, ...options });
      const ends = ["no end", "no end", "no end"];
      await until("the connection", () => client.connected, OPEN_MS);
      client.emit("a", () => (ends[0] = "end"));
      client.timeout(100).emit("a", () => (ends[1] = "end"));
      client.emit("a", () => (ends[2] = "end"));
      await waitAtMost(() => ends[1] === "end", OPEN_MS);
      await waitAtMost(() => ends[2] === "end", 400);
      client.disconnect();
      return ends;
    },
  );

/** This function gives the arguments of three calls of a hub method. The second one has an argument. */
const signalrArguments = (): Promise<readonly string[]> => {
  const seen: string[] = [];
  return withPushes(
    {
      answer: (frame, out) => {
        for (const text of frame.toString("utf8").split("\u001e").filter((one) => one !== "")) {
          const message = JSON.parse(text) as { readonly protocol?: string; readonly type?: number; readonly arguments?: unknown };
          if (message.protocol !== undefined) out.send("{}\u001e");
          if (message.type === 1) seen.push(jsonText(message.arguments));
        }
      },
    },
    async (peer) => {
      const hub = new HubConnectionBuilder().withUrl(`${peer.origin}/hub`, { transport: HttpTransportType.WebSockets, skipNegotiation: true, WebSocket: WsSocket } as IHttpConnectionOptions).configureLogging(LogLevel.None).build();
      await hub.start();
      await hub.send("a");
      await hub.send("a", 1);
      await hub.send("a");
      await waitAtMost(() => seen.length > 2, OPEN_MS);
      await hub.stop();
      return seen;
    },
  );
};

/** This function gives the headers of three SEND frames. The second one has a header. */
const stompHeaders = (): Promise<readonly string[]> => {
  const seen: string[] = [];
  return withPushes(
    {
      answer: (frame, out) => {
        const text = frame.toString("utf8");
        if (text.startsWith("CONNECT")) out.send("CONNECTED\nversion:1.2\n\n\0");
        if (text.startsWith("SEND")) seen.push(/^x-rig:(.*)$/m.exec(text)?.[1] ?? "none");
      },
    },
    async (peer) => {
      const client = new StompClient({ webSocketFactory: () => new WsSocket(peer.wsOrigin), reconnectDelay: 0 });
      client.activate();
      await until("the connection", () => client.connected, OPEN_MS);
      for (const option of [false, true, false]) client.publish({ destination: "/a", body: "b", ...(option ? { headers: headersOf(true) } : {}) });
      await waitAtMost(() => seen.length > 2, OPEN_MS);
      await client.deactivate({ force: true });
      return seen;
    },
  );
};

/** This function gives the broadcast configuration of the joins of three channels of Realtime. The second one has an option. */
const realtimeConfigs = (): Promise<readonly string[]> =>
  onSockets(async (origin, opened) => {
    const client = new RealtimeClient(`${origin}/socket`, { params: { apikey: "anon" }, transport: WsSocket as unknown as WebSocketLikeConstructor });
    client.channel("a").subscribe();
    client.channel("b", { config: { broadcast: { ack: true, self: true } } }).subscribe();
    client.channel("c").subscribe();
    const joins = (): readonly string[] => (opened[0]?.frames ?? []).map(({ text }) => JSON.parse(text) as readonly unknown[]).filter((one) => one[3] === "phx_join").map((one) => jsonText((one[4] as { readonly config: { readonly broadcast: unknown } }).config.broadcast));
    await until("the joins", () => joins().length > 2, OPEN_MS);
    const all = joins();
    await client.disconnect();
    return all;
  });

/** This function gives the payload of three operations of `graphql-ws`. The second one has variables. */
const graphqlPayloads = (): Promise<readonly string[]> => {
  const seen: string[] = [];
  return withPushes(
    {
      answer: (frame, out) => {
        const { type, payload } = JSON.parse(frame.toString("utf8")) as { readonly type: string; readonly payload?: { readonly variables?: unknown } };
        if (type === "connection_init") out.send('{"type":"connection_ack"}');
        if (type === "subscribe") seen.push(payload?.variables === undefined ? "none" : jsonText(payload.variables));
      },
    },
    async (peer) => {
      const client = createGraphqlClient({ url: peer.wsOrigin, webSocketImpl: WsSocket, retryAttempts: 0 });
      for (const option of [false, true, false]) client.subscribe({ query: QUERY, ...(option ? { variables: { v: 1 } } : {}) }, { next: () => undefined, error: () => undefined, complete: () => undefined });
      await waitAtMost(() => seen.length > 2, OPEN_MS);
      await client.dispose();
      return seen;
    },
  );
};

/** This function gives the frames of three sends of `ws`. The second one has the option `binary`. */
const wsSends = (positional: boolean): Promise<readonly string[]> =>
  onSockets(async (origin, opened) => {
    const socket = new WsSocket(origin);
    await until("the open", () => socket.readyState === WsSocket.OPEN, OPEN_MS);
    await new Promise<void>((resolve) => (positional ? socket.send("a", () => resolve()) : socket.send("a", {}, () => resolve())));
    await new Promise<void>((resolve) => socket.send("a", { binary: true }, () => resolve()));
    await new Promise<void>((resolve) => (positional ? socket.send("a", () => resolve()) : socket.send("a", {}, () => resolve())));
    await until("the frames", () => opened[0]?.frames.length === 3, OPEN_MS);
    socket.terminate();
    return (opened[0]?.frames ?? []).map(({ binary }) => (binary ? "binary" : "text"));
  });

/** This function gives what one form of a gRPC call sends: the metadata field of the option and the field of the deadline. */
async function grpcForms(forms: readonly ("full" | "metadata" | "options" | "short")[]): Promise<readonly string[]> {
  const peer = await startGrpcPeer(() => ({ body: envelope(0, stringValue("a")).bytes }));
  const client = new GrpcClient(peer.authority, credentials.createInsecure());
  const encode = (text: string): Buffer => Buffer.from(stringValue(text));
  const decode = (bytes: Buffer): string => fromBinary(StringValueSchema, bytes).value;
  const metadata = new Metadata();
  metadata.set(HEADER, "1");
  try {
    for (const form of forms) {
      await new Promise<void>((resolve, reject) => {
        const done = (error: ServiceError | null): void => (error === null ? resolve() : reject(error));
        const options: CallOptions = { deadline: Date.now() + 5_000 };
        if (form === "full") client.makeUnaryRequest("/rig.Echo/Unary", encode, decode, "x", metadata, options, done);
        if (form === "metadata") client.makeUnaryRequest("/rig.Echo/Unary", encode, decode, "x", metadata, done);
        if (form === "options") client.makeUnaryRequest("/rig.Echo/Unary", encode, decode, "x", options, done);
        if (form === "short") client.makeUnaryRequest("/rig.Echo/Unary", encode, decode, "x", done);
      });
    }
    return peer.calls.map(({ headers }) => `${String(headers[HEADER] ?? "none")} ${headers["grpc-timeout"] === undefined ? "no deadline" : "a deadline"}`);
  } finally {
    client.close();
    await peer.stop();
  }
}

/** This function gives the count of the keys of three playlists that one parser reads. The second playlist has a key. */
const playlistKeys = (): readonly string[] =>
  ["", '#EXT-X-KEY:METHOD=AES-128,URI="k"\n', ""].map((key) => {
    const { fragments } = M3U8Parser.parseLevelPlaylist(`#EXTM3U\n#EXT-X-TARGETDURATION:6\n${key}#EXTINF:6,\ns.ts\n#EXT-X-ENDLIST\n`, "https://media.example/live/index.m3u8", 0, PlaylistLevelType.MAIN, 0, null);
    return `keys ${String(Object.keys(fragments[0]?.levelkeys ?? {}).length)}`;
  });

/** The part of `dns-packet` that the case uses. The package has no declarations. */
const dnsPacket = createRequire(import.meta.url)("dns-packet") as { encode(message: object): Buffer };

/** The targets of the clients with one connection for many calls, and of the codecs. */
const sessionTargets: readonly ValueTarget[] = [
  socketTarget("@grpc/grpc-js", "the metadata and the deadline", "none no deadline", "1 a deadline", () => grpcForms(["short", "full", "short"]), {
    dims: { form: "positional args", option: "timeout" },
    detail: "the metadata alone, and then the options alone",
    expected: ["1 no deadline", "none a deadline"],
    call: () => grpcForms(["metadata", "options"]),
  }),
  socketTarget("@microsoft/signalr", "an argument", "[]", "[1]", signalrArguments),
  socketTarget("@stomp/stompjs", "a header", "none", "1", stompHeaders),
  socketTarget("@supabase/phoenix", "the parameters of a channel", "{}", '{"a":1}', () => phoenixJoins(supabasePhoenix.Socket)),
  socketTarget("@supabase/realtime-js", "the configuration of a channel", '{"ack":false,"self":false}', '{"ack":true,"self":true}', realtimeConfigs),
  socketTarget("birpc", "a call as an event", "request [] undefined", "event [1] undefined", birpcCalls),
  socketTarget("dns-packet", "the flags", "flags 0", "flags 256", () => Promise.resolve([false, true, false].map((option) => `flags ${String(dnsPacket.encode({ type: "query", questions: [], ...(option ? { flags: 256 } : {}) }).readUInt16BE(2))}`))),
  socketTarget("engine.io-client", "a header", "none", "1", () =>
    threeHandshakes((origin, option) => {
      const socket = new EngineSocket(origin.replace("ws", "http"), { transports: ["websocket"], ...(option ? { extraHeaders: headersOf(true) } : {}) });
      return () => socket.close();
    }, ENGINE_OPEN),
  ),
  socketTarget("faye-websocket", "a header", "none", "1", () =>
    threeHandshakes((origin, option) => {
      const socket = new faye.Client(origin, [], option ? { headers: { ...headersOf(true) } } : {});
      return () => socket.close();
    }),
  ),
  socketTarget("graphql-ws", "the variables", "none", '{"v":1}', graphqlPayloads),
  socketTarget("hls.js", "a key", "keys 0", "keys 1", () => Promise.resolve(playlistKeys())),
  socketTarget("mqtt", "the options of a publish", "qos 0 retain false", "qos 1 retain true", mqttPublishes),
  socketTarget("phoenix", "the parameters of a channel", "{}", '{"a":1}', () => phoenixJoins(PhoenixSocket as unknown as PhoenixClass)),
  socketTarget("pusher-js", "a parameter of the authorization", "none", "1", pusherParams),
  socketTarget("rxjs", "a serializer", '{"a":1}', "own", rxjsFrames),
  socketTarget("socket.io-client", "a time-out", "no end", "end", () => emits({}), { ...between("a time-out, with the queue of the retries", "no end", "end", () => emits({ retries: 3, ackTimeout: 60_000 })) }),
  socketTarget("sockjs-client", "a session id", "own", "rig-session", () =>
    threeHandshakes(
      (origin, option) => {
        const socket = new SockJS(origin.replace("ws", "http"), undefined, { transports: ["websocket"], ...(option ? { sessionId: () => "rig-session" } : {}) });
        return () => socket.close();
      },
      "o",
      ({ url }) => (url.includes("rig-session") ? "rig-session" : "own"),
    ),
  ),
  socketTarget("websocket", "a header", "none", "1", () =>
    threeHandshakes((origin, option) => {
      const socket = option ? new W3C(origin, undefined, undefined, headersOf(true)) : new W3C(origin);
      return () => socket.close();
    }),
  ),
  socketTarget("ws", "the option binary", "text", "binary", () => wsSends(false), { ...between("the option binary, beside sends with a callback only", "text", "binary", () => wsSends(true)) , dims: { form: "positional args", option: "variables" } }),
];

/** The targets of C042: an option of a call acts on that call only, and in each form of the call. */
export const callOptionTargets: readonly ValueTarget[] = [...httpTargets, ...sessionTargets];
