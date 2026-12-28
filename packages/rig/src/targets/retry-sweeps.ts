/**
 * The sweeps on a call that the client makes again. They examine a late event of an old connection (C011) and the work
 * that a new connection takes over (C012). They also examine the wait before a retry (C045), and a limit on a peer that
 * gives no answer (C046).
 */
import { clientOf } from "./client-of.ts";
import { createRequire } from "node:module";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer, type AddressInfo, type Socket as NetSocket } from "node:net";
import { fromBinary } from "@bufbuild/protobuf";
import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import { Client as GrpcClient, credentials } from "@grpc/grpc-js";
import { Socket as EngineSocket, Transport } from "engine.io-client";
import { FetchRequest } from "ethers";
import { createClient as createHttpClient } from "graphql-http";
import { createClient as createGraphqlClient } from "graphql-ws";
import { Upload } from "tus-js-client";
import { Agent, Client as UndiciClient, RetryAgent, request, WebSocket as UndiciWebSocket } from "undici";
import { createClient as createViemClient, webSocket as viemWebSocket } from "viem";
import { startGrpcPeer, type GrpcPeer } from "./adapter-length-prefixed.ts";
import { codeName, stringValue } from "./connect-web.ts";
import { httpCallers, QUERY, startRecorder, type PeerReply } from "./http-callers.ts";
import { LATE_MS, lastConnection } from "./life-sweeps.ts";
import { RETRY_MS, sessionClients, startSessionPeer, type SessionPeer } from "./session-clients.ts";
import { suiteEntry, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { tick, until, waitAtMost } from "./until.ts";

/** The time in ms in which a client opens a session. */
const OPEN_MS = 4_000;

// ---------------------------------------------------------------------------------------------------------------------
// C011

/** A client that can open a connection again after its stop. */
interface Reopened {
  /** This function opens a connection and listens. It gives the function that ends the connection. */
  open(item: (value: unknown) => void): Promise<() => void>;
}

/** This function opens a connection, ends it, and opens a new one. The old connection ends late, or in time. */
async function reopened(name: string, make: (origin: string) => Reopened, late: boolean): Promise<readonly string[]> {
  const peer: SessionPeer = await startSessionPeer(clientOf(sessionClients, name));
  const stops: (() => void)[] = [];
  try {
    const client = make(`${peer.origin}/base/x`);
    const items: unknown[] = [];
    const give = async (value: string): Promise<void> => {
      // The subscription can be on its way to the peer, so the case sends the value again.
      for (let turn = 0; turn < 40 && !items.includes(value); turn += 1) {
        lastConnection(peer).send(value);
        await tick(25);
      }
    };
    stops.push(await client.open((value) => items.push(value)));
    await until("the first connection", () => peer.connections[0]?.ready() === true, OPEN_MS);
    await give("first");
    const old = lastConnection(peer);
    if (late) old.hold();
    stops[0]?.();
    if (!late) await until("the end of the old connection", () => !old.open(), OPEN_MS);
    stops.push(await client.open((value) => items.push(value)));
    // A client can wait for the end of the old connection before it opens a new one.
    await waitAtMost(() => peer.connections[1]?.ready() === true, LATE_MS);
    items.length = 0;
    if (late) {
      old.send("late");
      await tick();
      old.cut();
      await tick(LATE_MS / 3);
    }
    await until("the new connection", () => peer.connections[1]?.ready() === true, OPEN_MS);
    await give("next");
    return [`the new connection gives ${[...new Set(items)].join(",")}`, `open connections ${String(peer.connections.filter((one) => one.open()).length)}`];
  } finally {
    stops.at(-1)?.();
    await peer.close();
  }
}

/** The lazy client of `graphql-ws` with `retryAttempts` retries: it closes its connection when it has no subscription. */
const lazyGraphql = (retryAttempts: number) => (origin: string): Reopened => {
  const client = createGraphqlClient({ url: origin.replace("http", "ws"), webSocketImpl: UndiciWebSocket, lazy: true, retryAttempts, retryWait: () => tick(RETRY_MS) });
  return { open: (item) => Promise.resolve(client.subscribe({ query: "subscription { a }" }, { next: (value) => item((value.data as { readonly a?: unknown }).a), error: () => undefined, complete: () => undefined })) };
};

/** The WebSocket client of `viem`: `close()` ends its connection, and the next call opens a new one. */
const viemRpc = (origin: string): Reopened => {
  const client = createViemClient({ transport: viemWebSocket(origin.replace("http", "ws"), { reconnect: { attempts: 5, delay: 50 }, retryCount: 0, keepAlive: false }) });
  return {
    open: async (item) => {
      const rpc = await client.transport.getRpcClient();
      await client.transport.subscribe({ params: ["newPendingTransactions"], onData: (data) => item((data as { readonly result?: unknown }).result), onError: () => undefined });
      return () => rpc.close();
    },
  };
};

/** The bodies of the peer, by the path of the request. */
const BODIES: ReadonlyMap<string, string> = new Map(["/a", "/b", "/c"].map((path) => [path, `the body of ${path}`]));

/** This function runs `use` on the origin of a peer that ends each connection of `cut` paths after the headers, or before them. */
async function onCuttingPeer<T>(cut: "before headers" | "mid-body", use: (origin: string, paths: readonly string[]) => Promise<T>): Promise<T> {
  const paths: string[] = [];
  const server = createHttpServer((incoming, response) => {
    paths.push(incoming.url ?? "");
    if (incoming.url !== "/cut") return void response.end(BODIES.get(incoming.url ?? "") ?? "no body");
    if (cut === "before headers") return void incoming.socket.destroy();
    response.writeHead(200, { "content-length": "100" });
    response.write("a part");
    setTimeout(() => incoming.socket.destroy(), 20);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await use(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, paths);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

/** This function gets `path` on the one connection of `client`. */
async function getText(client: UndiciClient, path: string): Promise<string> {
  try {
    return await (await client.request({ method: "GET", path })).body.text();
  } catch {
    return `no answer for ${path}`;
  }
}

/** A transport of `engine.io-client` in memory. The case gives each event of it. */
abstract class MemoryTransport extends Transport {
  doOpen(): void {
    // The client sets the transport after this function returns.
    setImmediate(() => this.greet());
  }
  /** This function opens the transport. The transport of the polling also gives the handshake. */
  protected greet(): void {
    this.onOpen();
  }
  doClose(): void {
    this.onClose();
  }
  write(packets: readonly { readonly type: string; readonly data?: unknown }[]): void {
    if (packets.some((one) => one.type === "ping" && one.data === "probe")) setImmediate(() => this.onData("3probe"));
  }
  /** This function gives the message `text` to the client. */
  message(text: string): void {
    this.onData(`4${text}`);
  }
  /** This function gives the late event `event` to the client. */
  late(event: "error event" | "close event"): void {
    if (event === "error event") this.onError("a late error", new Error("late"));
    else this.onClose({ description: "a late close" });
  }
}

/** The transport that opens the session. The client leaves it when the second transport is ready. */
class FirstTransport extends MemoryTransport {
  get name(): string {
    return "polling";
  }
  override pause(paused: () => void): void {
    paused();
  }
  protected override greet(): void {
    super.greet();
    this.onData(`0${JSON.stringify({ sid: "rig", upgrades: ["websocket"], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`);
  }
}

/** The transport that the client takes in the upgrade. */
class SecondTransport extends MemoryTransport {
  get name(): string {
    return "websocket";
  }
}

/** This function upgrades a session of `engine.io-client`. Then the first transport gives a message and the event `event`. */
async function upgraded(event?: "error event" | "close event"): Promise<readonly string[]> {
  const socket = new EngineSocket("ws://127.0.0.1:9", { transports: [FirstTransport, SecondTransport] });
  const events: string[] = [];
  let first: Transport | undefined;
  socket.on("open", () => void (first = socket.transport));
  socket.on("message", (data: string) => events.push(`message ${data}`));
  socket.on("error", () => events.push("error"));
  socket.on("close", () => events.push("close"));
  try {
    await until("the upgrade", () => socket.transport instanceof SecondTransport, OPEN_MS);
    if (event !== undefined && first instanceof FirstTransport) {
      first.message("late");
      first.late(event);
      await tick();
    }
    if (socket.transport instanceof SecondTransport) socket.transport.message("next");
    return [`first transport ${first?.name ?? "none"}`, `state ${socket.readyState}`, ...events];
  } finally {
    socket.close();
  }
}

/** The cases of C011 of the upgrade from one transport to another. */
const upgradeCases: readonly SweepCase[] = ([undefined, "error event", "close event"] as const).map((event) => ({
  ...(event === undefined ? {} : { dims: { late: event } }),
  detail: event === undefined ? "control: the first transport gives no event after the upgrade" : `the first transport gives a message and a late ${event} after the upgrade`,
  control: event === undefined,
  expected: ["first transport polling", "state open", "message next"],
  call: () => upgraded(event),
}));

/** The cases of C011 of a client that opens a connection again. */
const reopenCases = (name: string, make: (origin: string) => Reopened, lates: readonly boolean[] = [false, true], note = ""): readonly SweepCase[] =>
  lates.map((late) => ({
    dims: { late: "close event", trigger: "unsubscribe and subscribe while connecting" },
    detail: late ? `the old connection gives a message and ends late${note}` : "control: the old connection ends in time",
    control: !late,
    expected: ["the new connection gives next", "open connections 1"],
    call: () => reopened(name, make, late),
  }));

/** The targets of C011 of the clients with an own way to open a connection again. */
export const reopenedTargets: readonly ValueTarget[] = [
  sweepTarget("engine.io-client", "upgraded", upgradeCases),
  sweepTarget("graphql-ws", "reopened", [
    // The number 5 is the default of the client.
    ...reopenCases("graphql-ws", lazyGraphql(5)),
    ...reopenCases("graphql-ws", lazyGraphql(0), [true], ", and the app sets no retry"),
  ]),
  sweepTarget("viem", "reopened", reopenCases("viem", viemRpc)),
  sweepTarget("undici", "reopened", [
    {
      detail: "control: three requests, one after the other",
      control: true,
      expected: ["the body of /a", "the body of /b", "the body of /c"],
      call: () =>
        onCuttingPeer("mid-body", async (origin) => {
          const client = new UndiciClient(origin);
          const texts = [await getText(client, "/a"), await getText(client, "/b"), await getText(client, "/c")];
          await client.destroy();
          return texts;
        }),
    },
    {
      dims: { late: "close event", trigger: "fast transport failure" },
      detail: "a request at once after the cut of the connection",
      expected: ["no answer for /cut", "the body of /b", "the body of /c"],
      call: () =>
        onCuttingPeer("mid-body", async (origin) => {
          const client = new UndiciClient(origin);
          const texts = [await getText(client, "/cut"), await getText(client, "/b"), await getText(client, "/c")];
          await client.destroy();
          return texts;
        }),
    },
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// C012

/** This function starts three requests at one time on one connection. The first one is `/cut` or `/a`. */
const queued = (cut: "before headers" | "mid-body", first: "/cut" | "/a"): Promise<readonly string[]> =>
  onCuttingPeer(cut, async (origin, paths) => {
    const client = new UndiciClient(origin, { pipelining: 1 });
    const texts = await Promise.all([first, "/b", "/c"].map((path) => getText(client, path)));
    await client.destroy();
    return [...texts, `requests ${paths.join(" ")}`];
  });

/** The targets of C012 of the requests that wait for a connection: a new connection sends each one of them one time. */
export const queuedRequestTargets: readonly ValueTarget[] = [
  sweepTarget("undici", "queued-requests", [
    { detail: "control: the connection stays", control: true, expected: ["the body of /a", "the body of /b", "the body of /c", "requests /a /b /c"], call: () => queued("mid-body", "/a") },
    { dims: { operation: "buffered send", phase: "open" }, detail: "the connection ends before the headers of the first request", expected: ["no answer for /cut", "the body of /b", "the body of /c", "requests /cut /b /c"], call: () => queued("before headers", "/cut") },
    { dims: { operation: "buffered send", phase: "open" }, detail: "the connection ends in the body of the first request", expected: ["no answer for /cut", "the body of /b", "the body of /c", "requests /cut /b /c"], call: () => queued("mid-body", "/cut") },
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// C045

/** A client that makes a failed request again. */
interface RetryCaller {
  readonly package: string;
  /** The status that the client tries again. */
  readonly status: number;
  /** The client reads `Retry-After`. */
  readonly readsRetryAfter: boolean;
  readonly reply: PeerReply;
  /** The app gives the wait as a promise of its own, so an abort does not end it. */
  readonly ownWait?: boolean;
  readonly call: (base: string, signal: AbortSignal) => Promise<unknown>;
}

/** A plain success. */
const DONE: PeerReply = { status: 200, headers: { "content-type": "text/plain" }, body: "done" };

/** The reply of a GraphQL server. */
const GRAPHQL: PeerReply = { status: 200, headers: { "content-type": "application/json" }, body: '{"data":{"a":1}}' };

/** The wait in ms before the retry of a client that takes the wait from the app. */
const WAIT_MS = 500;

/** The parts of `@apollo/client/link/retry` and of `@apollo/client` that the sweep uses. */
interface ApolloLinks {
  readonly RetryLink: new (options: object) => object;
  readonly HttpLink: new (options: object) => object;
  readonly ApolloLink: { from(links: readonly object[]): object; execute(link: object, operation: object, context: object): { subscribe(observer: object): { unsubscribe(): void } } };
  readonly ApolloClient: new (options: object) => object;
  readonly InMemoryCache: new () => object;
  readonly gql: (text: string) => object;
}

/** The clients with a retry of a request. */
const retryCallers: readonly RetryCaller[] = [
  {
    package: "@apollo/client",
    status: 503,
    readsRetryAfter: false,
    reply: GRAPHQL,
    call: (base, signal) => {
      const load = createRequire(suiteEntry);
      const { ApolloClient, ApolloLink, HttpLink, InMemoryCache, gql, RetryLink } = { ...(load("@apollo/client") as ApolloLinks), ...(load("@apollo/client/link/retry") as ApolloLinks) };
      const link = ApolloLink.from([new RetryLink({ delay: { initial: WAIT_MS, jitter: false }, attempts: { max: 3 } }), new HttpLink({ uri: base })]);
      const client = new ApolloClient({ cache: new InMemoryCache(), link });
      return new Promise((resolve, reject) => {
        const live = ApolloLink.execute(link, { query: gql(QUERY), variables: {} }, { client }).subscribe({ next: resolve, error: reject });
        signal.addEventListener("abort", () => {
          live.unsubscribe();
          reject(new Error("The app ends the subscription."));
        });
      });
    },
  },
  {
    package: "@opentelemetry/exporter-trace-otlp-proto",
    status: 503,
    readsRetryAfter: true,
    reply: { ...DONE, body: "" },
    call: (base) => httpCallers.find((one) => one.package === "@opentelemetry/exporter-trace-otlp-proto")?.call({ base, attempts: 3 }) ?? Promise.reject(new Error("The table has no exporter.")),
  },
  {
    package: "ethers",
    status: 429,
    readsRetryAfter: true,
    reply: DONE,
    call: async (base, signal) => {
      const call = new FetchRequest(base);
      call.setThrottleParams({ slotInterval: 1 });
      signal.addEventListener("abort", () => call.cancel());
      return (await call.send()).bodyText;
    },
  },
  {
    package: "graphql-http",
    ownWait: true,
    status: 503,
    readsRetryAfter: false,
    reply: GRAPHQL,
    call: (base, signal) =>
      new Promise((resolve, reject) => {
        const client = createHttpClient({ url: base, shouldRetry: () => new Promise((again) => setTimeout(() => again(true), WAIT_MS)) });
        const dispose = client.subscribe({ query: QUERY }, { next: resolve, error: reject, complete: () => reject(new Error("The app ends the subscription.")) });
        signal.addEventListener("abort", dispose);
      }),
  },
  {
    package: "tus-js-client",
    status: 503,
    readsRetryAfter: false,
    reply: { status: 201, headers: { "tus-resumable": "1.0.0", location: "/files/1", "upload-offset": "3" }, body: "" },
    call: (base, signal) =>
      new Promise((resolve, reject) => {
        const upload = new Upload(Buffer.from("rig"), { endpoint: base, retryDelays: [WAIT_MS, WAIT_MS], uploadDataDuringCreation: true, onSuccess: () => resolve("done"), onError: reject });
        signal.addEventListener("abort", () => {
          upload.abort().then(() => reject(new Error("The app aborts the upload.")), reject);
        });
        upload.start();
      }),
  },
  {
    package: "undici",
    status: 503,
    readsRetryAfter: true,
    reply: DONE,
    call: async (base, signal) => {
      const dispatcher = new RetryAgent(new Agent(), { minTimeout: 10 });
      try {
        return await (await request(base, { dispatcher, signal })).body.text();
      } finally {
        await dispatcher.close();
      }
    },
  },
];

/** What the peer sees of one call whose first request fails. */
interface RetryRun {
  /** The waits in ms between two requests. */
  readonly waits: readonly number[];
  /** The time in ms from the abort of the app to the end of the call. */
  readonly endMs: number;
  readonly failed: boolean;
}

/** This function makes one call. The first `failures` requests get the status of the client and the field `Retry-After`. */
async function retryRun(caller: RetryCaller, retryAfter: string | undefined, abortMs?: number): Promise<RetryRun> {
  const times: number[] = [];
  const peer = await startRecorder(() => {
    times.push(performance.now());
    return times.length > 1 ? caller.reply : { status: caller.status, headers: retryAfter === undefined ? {} : { "retry-after": retryAfter }, body: "busy" };
  });
  try {
    const control = new AbortController();
    const ended = caller.call(peer.origin, control.signal).then(
      () => false,
      () => true,
    );
    let endMs = 0;
    if (abortMs !== undefined) {
      await until("the first request", () => times.length > 0, OPEN_MS);
      await tick(abortMs);
      const start = performance.now();
      control.abort();
      await Promise.race([ended, tick(3_000)]);
      endMs = performance.now() - start;
      await tick(Math.max(0, 1_300 - endMs));
    }
    const failed = await ended;
    return { waits: times.slice(1).map((time, index) => time - (times[index] ?? 0)), endMs, failed };
  } finally {
    await peer.close();
  }
}

/** This function gives the result of a call that waits: the client makes one more request, and not before `leastMs`. */
async function waitsFor(caller: RetryCaller, retryAfter: string | undefined, leastMs: number): Promise<readonly string[]> {
  const { waits, failed } = await retryRun(caller, retryAfter);
  const [wait = 0] = waits;
  return [failed ? "the call fails" : "the call gives its result", `retries ${String(waits.length)}`, wait >= leastMs ? "the wait is long enough" : "the wait is too short"];
}

/** The values of a call that waits for its time. */
const WAITED = ["the call gives its result", "retries 1", "the wait is long enough"];

/** This function gives the cases of C045 of one client. */
const retryCases = (caller: RetryCaller): readonly SweepCase[] => [
  { dims: { clients: "1" }, detail: "control: a failure and then a success", control: true, expected: WAITED, call: () => waitsFor(caller, undefined, 0) },
  ...(caller.readsRetryAfter
    ? [
        // A timer can end 1 ms early, so each limit is a small part shorter than the time.
        { dims: { clients: "1", input: "Retry-After seconds" }, detail: "Retry-After: 1", expected: WAITED, call: () => waitsFor(caller, "1", 950) },
        // The date has no parts of a second, so a date 3 s ahead is at least 2 s ahead.
        { dims: { clients: "1", input: "Retry-After HTTP-date" }, detail: "Retry-After: the date in 3 s", expected: WAITED, call: () => waitsFor(caller, new Date(Date.now() + 3_000).toUTCString(), 1_900) },
      ]
    : [{ dims: { clients: "1", input: "no jitter option" }, detail: `the app sets a wait of ${String(WAIT_MS)} ms`, expected: WAITED, call: () => waitsFor(caller, undefined, WAIT_MS * 0.95) }]),
  // The exporter has no call that ends one export.
  ...(caller.package === "@opentelemetry/exporter-trace-otlp-proto"
    ? []
    : [
        {
          dims: { clients: "1", input: "abort during the delay" },
          detail: "the app ends the call in the wait",
          expected: ["retries 0", ...(caller.ownWait === true ? [] : ["the call ends at once"])],
          call: async () => {
            const { waits, endMs } = await retryRun(caller, caller.readsRetryAfter ? "1000" : undefined, 100);
            return [`retries ${String(waits.length)}`, ...(caller.ownWait === true ? [] : [endMs < 300 ? "the call ends at once" : "the call ends late"])];
          },
        },
      ]),
];

/** The method of the unary calls of the gRPC cases. */
const UNARY = "/rig.Echo/Unary";

/** This function makes a call of `@grpc/grpc-js` with a retry policy. The first answer has the status 14 and the pushback `pushback`. */
async function grpcRetry(pushback: string | undefined, leastMs: number, cancel = false): Promise<readonly string[]> {
  const times: number[] = [];
  const peer = await startGrpcPeer(() => {
    times.push(performance.now());
    if (times.length > 1) return { body: concat(stringValue("a")) };
    const trailers = { "grpc-status": "14", ...(pushback === undefined ? {} : { "grpc-retry-pushback-ms": pushback }) };
    return { headers: trailers, trailers: null };
  });
  const policy = { methodConfig: [{ name: [{}], retryPolicy: { maxAttempts: 3, initialBackoff: "0.05s", maxBackoff: "0.05s", backoffMultiplier: 1, retryableStatusCodes: ["UNAVAILABLE"] } }] };
  const client = new GrpcClient(peer.authority, credentials.createInsecure(), { "grpc.service_config": JSON.stringify(policy) });
  try {
    const result = await new Promise<string>((resolve) => {
      const call = client.makeUnaryRequest(UNARY, (text: string) => Buffer.from(stringValue(text)), (bytes: Buffer) => fromBinary(StringValueSchema, bytes).value, "x", (error) => resolve(error === null ? "the call gives its result" : `the call fails with ${codeName(error.code)}`));
      if (cancel) setTimeout(() => call.cancel(), 200);
    });
    if (cancel) await tick(1_300);
    const wait = (times[1] ?? Number.POSITIVE_INFINITY) - (times[0] ?? 0);
    return [result, `retries ${String(times.length - 1)}`, wait >= leastMs ? "the wait is long enough" : "the wait is too short"];
  } finally {
    client.close();
    await peer.stop();
  }
}

/** This function gives one message with the prefix of gRPC. */
const concat = (bytes: Uint8Array): Uint8Array => Uint8Array.of(0, 0, 0, 0, bytes.length, ...bytes);

/** The targets of C045: a retry waits for the time that the peer or the app gives, and an abort ends the wait. */
export const retryWaitTargets: readonly ValueTarget[] = [
  ...retryCallers.map((caller) => sweepTarget(caller.package, "retry-wait", retryCases(caller))),
  sweepTarget("@grpc/grpc-js", "retry-wait", [
    { dims: { clients: "1" }, detail: "control: a failure and then a success", control: true, expected: WAITED, call: () => grpcRetry(undefined, 0) },
    { dims: { clients: "1", input: "Retry-After seconds" }, detail: "a pushback of 700 ms", expected: WAITED, call: () => grpcRetry("700", 650) },
    { dims: { clients: "1", input: "huge Retry-After" }, detail: "a pushback of -1: the client does not try again", expected: [`the call fails with ${codeName(14)}`, "retries 0", "the wait is long enough"], call: () => grpcRetry("-1", 0) },
    { dims: { clients: "1", input: "abort during the delay" }, detail: "the app cancels the call in the wait", expected: [`the call fails with ${codeName(1)}`, "retries 0", "the wait is long enough"], call: () => grpcRetry("1000", 0, true) },
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// C046

/** This function starts a TCP peer that reads and gives no answer. */
async function startSilentPeer(): Promise<Pick<GrpcPeer, "authority" | "cut" | "stop">> {
  const sockets = new Set<NetSocket>();
  const server = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.resume();
  });
  const cut = (): void => {
    for (const socket of sockets) socket.destroy();
  };
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    authority: `127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    cut,
    stop: () =>
      new Promise((resolve) => {
        cut();
        server.close(() => resolve());
      }),
  };
}

/** What ends a gRPC call on a peer with no answer. */
type GrpcEnd = "deadline" | "cancel" | "cut";

/** This function makes a gRPC call on a peer that does not answer. */
async function stalledGrpc(stall: "connection" | "headers", end: GrpcEnd): Promise<readonly string[]> {
  const peer = stall === "connection" ? await startSilentPeer() : await startGrpcPeer(() => undefined);
  const client = new GrpcClient(peer.authority, credentials.createInsecure());
  try {
    let code: number | undefined;
    const call = client.makeUnaryRequest(UNARY, (text: string) => Buffer.from(stringValue(text)), (bytes: Buffer) => bytes, "x", end === "deadline" ? { deadline: Date.now() + 300 } : {}, (error) => (code = error === null ? 0 : error.code));
    if (end === "cancel") setTimeout(() => call.cancel(), 200);
    if (end === "cut") setTimeout(() => peer.cut(), 200);
    await waitAtMost(() => code !== undefined, 3_000);
    return [code === undefined ? "the call hangs" : `ends with ${codeName(code)}`];
  } finally {
    client.close();
    await peer.stop();
  }
}

/** The targets of C046 of the gRPC client: a deadline, a cancel and a lost connection end a call on a peer with no answer. */
export const stalledGrpcTargets: readonly ValueTarget[] = [
  sweepTarget("@grpc/grpc-js", "stalled-calls", [
    { dims: { control: "abort signal", stall: "before headers", transport: "streaming" }, detail: "control: the peer cuts the connection", control: true, expected: [`ends with ${codeName(14)}`], call: () => stalledGrpc("headers", "cut") },
    { dims: { control: "timeout option", stall: "before headers", transport: "streaming" }, detail: "a deadline, and no answer to the call", expected: [`ends with ${codeName(4)}`], call: () => stalledGrpc("headers", "deadline") },
    { dims: { control: "abort signal", stall: "before headers", transport: "streaming" }, detail: "a cancel, and no answer to the call", expected: [`ends with ${codeName(1)}`], call: () => stalledGrpc("headers", "cancel") },
    { dims: { control: "timeout option", stall: "before headers", transport: "streaming" }, detail: "a deadline, and no answer to the preface of HTTP/2", expected: [`ends with ${codeName(4)}`], call: () => stalledGrpc("connection", "deadline") },
    { dims: { control: "abort signal", stall: "before headers", transport: "streaming" }, detail: "a cancel, and no answer to the preface of HTTP/2", expected: [`ends with ${codeName(1)}`], call: () => stalledGrpc("connection", "cancel") },
  ]),
];
