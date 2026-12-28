/**
 * The functions that an app gives to a client: a factory, an interceptor, a serializer, an authorization callback. In
 * each case one of them throws. The classes are C003 (the app gets the first cause) and C009 (a thrown value that is
 * not an `Error` is not a success). A worker runs each case, because a client can lose the exception into the process.
 */
import { createRequire } from "node:module";
import * as amplifyCore from "@aws-amplify/core";
import { generateClient } from "@aws-amplify/api-graphql/internals";
import { create, toBinary } from "@bufbuild/protobuf";
import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import { createConnectTransport } from "@connectrpc/connect-node";
import { Client as GrpcClient, credentials } from "@grpc/grpc-js";
import { encode as msgpackEncode, ExtensionCodec } from "@msgpack/msgpack";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { Client as StompClient } from "@stomp/stompjs";
import { PostgrestClient } from "@supabase/postgrest-js";
import { RealtimeClient } from "@supabase/realtime-js";
import { Utf8, vectorFromArray } from "apache-arrow";
import { createBirpc } from "birpc";
import { Socket as EngineSocket, Transport, type TransportCtor } from "engine.io-client";
import { FetchRequest, JsonRpcProvider, Network } from "ethers";
import { GraphQLClient } from "graphql-request";
import { createClient as createGraphqlClient } from "graphql-ws";
import { MqttClient } from "mqtt";
import { addExtension, pack } from "msgpackr";
import PartySocket from "partysocket/ws";
import { Socket as PhoenixSocket } from "phoenix";
import protobuf from "protobufjs";
import { webSocket } from "rxjs/webSocket";
import { io } from "socket.io-client";
import { Upload } from "tus-js-client";
import { Agent, WebSocket as UndiciWebSocket } from "undici";
import { WebSocket as WsSocket } from "ws";
import { runScenario } from "../scenario-run.ts";
import { supabasePhoenix } from "./adapter-json-ws.ts";
import { SockJS } from "./adapter-text-frames.ts";
import { unaryClient } from "./connect-web.ts";
import { httpCallers, oneSpan, startRecorder } from "./http-callers.ts";
import { causeText } from "./http-sweeps.ts";
import { Pusher } from "./memory-pusher.ts";
import { startSessionPeer, sessionClients } from "./session-clients.ts";
import { sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { EscapeScenarios, ValueTarget } from "./target.ts";
import { tick } from "./until.ts";

/** What the app gets from the client. */
interface AppSignals {
  /** The client gives a failure to the app: a rejection, an event of an error, or a close event. */
  failed(value: unknown): void;
  /** The client gives a success to the app. */
  done(): void;
}

/** One function of an app. */
interface AppFunction {
  /** The npm name of the package. */
  readonly package: string;
  /** The name of the function in the API of the client. */
  readonly what: string;
  /** The source of the value in the catalog. */
  readonly source: "remote function" | "url provider" | "auth callback" | "transport send";
  /** The classes of the function. A codec has only C003. */
  readonly classes: readonly ("C003" | "C009")[];
  /** This function starts one call. The function of the app is `hook`: it throws the value of the case, or it returns. */
  readonly call: (hook: () => void, app: AppSignals) => unknown;
}

const BOTH = ["C003", "C009"] as const;
const load = createRequire(import.meta.url);

/** The part of `dns-packet` that the table uses. The package publishes no types. */
const dnsPacket = load("dns-packet") as { encode(packet: object): Uint8Array };

/** A server that nothing listens on. A call gets to it only after the function of the app. */
const NOWHERE = "127.0.0.1:9";

/** This function starts the peer of the session client `name`. */
async function sessionOrigin(name: string): Promise<string> {
  const client = sessionClients.find((one) => one.package === name);
  if (client === undefined) throw new Error(`The table of the session clients has no client "${name}".`);
  return (await startSessionPeer(client)).origin;
}

/** This function gives the origin of a peer with the replies of the HTTP client `name`. */
async function httpOrigin(name: string): Promise<string> {
  const caller = httpCallers.find((one) => one.package === name);
  if (caller === undefined) throw new Error(`The table of the HTTP callers has no client "${name}".`);
  return (await startRecorder(caller.reply)).origin;
}

/** This function gives the text of a function of a codec that the app gives. */
const text = (hook: () => void): string => {
  hook();
  return "a";
};

/** This function gives the signals of a class `Socket` with the API of `phoenix`. */
const phoenixFunction = (name: string, Socket: typeof PhoenixSocket): AppFunction => ({
  package: name,
  what: "the function params",
  source: "auth callback",
  classes: BOTH,
  call: async (hook, app) => {
    const client = new Socket(`${(await sessionOrigin(name)).replace(/^http/, "ws")}/socket`, { transport: UndiciWebSocket, params: () => ({ token: text(hook) }) });
    client.onOpen(app.done);
    client.onError(app.failed);
    client.connect();
  },
});

/** The transport of an app for `engine.io-client`. It opens after its function returns. */
class AppTransport extends Transport {
  static hook: () => void = () => undefined;
  get name(): string {
    return "app";
  }
  doOpen(): void {
    AppTransport.hook();
    // The client sets the transport after this function returns.
    setImmediate(() => this.greet());
  }
  greet(): void {
    this.onOpen();
    this.onData(`0${JSON.stringify({ sid: "rig", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`);
  }
  doClose(): void {
    this.onClose();
  }
  write(): void {}
}

/** The table, in the order of the names. */
const appFunctions: readonly AppFunction[] = [
  { package: "@bufbuild/protobuf", what: "a getter of a message", source: "remote function", classes: ["C003"], call: (hook) => toBinary(StringValueSchema, Object.defineProperty(create(StringValueSchema), "value", { get: () => text(hook) })) },
  {
    package: "@connectrpc/connect-node",
    what: "an interceptor",
    source: "auth callback",
    classes: BOTH,
    call: async (hook) =>
      unaryClient(
        createConnectTransport({
          baseUrl: await httpOrigin("@connectrpc/connect-node"),
          httpVersion: "1.1",
          interceptors: [
            (next) => (request) => {
              hook();
              return next(request);
            },
          ],
        }),
      ).unary({ value: "a" }),
  },
  {
    package: "@grpc/grpc-js",
    what: "the serializer of the request",
    source: "transport send",
    classes: ["C009"],
    call: (hook, app) => {
      const client = new GrpcClient(NOWHERE, credentials.createInsecure());
      client.makeUnaryRequest(
        "/rig/call",
        () => Buffer.from(text(hook)),
        (bytes) => bytes,
        "a",
        // The control gets the error of the refused connection, with the code 14 (UNAVAILABLE).
        (error) => (error === null || error.code === 14 ? app.done() : app.failed(error)),
      );
    },
  },
  { package: "@msgpack/msgpack", what: "the encoder of an extension", source: "remote function", classes: ["C003"], call: (hook) => {
      const extensionCodec = new ExtensionCodec();
      extensionCodec.register({ type: 1, encode: (value) => (value instanceof Map ? new TextEncoder().encode(text(hook)) : null), decode: () => null });
      return msgpackEncode(new Map(), { extensionCodec });
    } },
  {
    package: "@opentelemetry/exporter-trace-otlp-proto",
    what: "the function headers",
    source: "auth callback",
    classes: ["C009"],
    call: async (hook, app) => {
      const exporter = new OTLPTraceExporter({ url: await httpOrigin("@opentelemetry/exporter-trace-otlp-proto"), headers: () => Promise.resolve({ "x-rig": text(hook) }), timeoutMillis: 1_000 });
      exporter.export([oneSpan("rig")], (result) => (result.code === 0 ? app.done() : app.failed(result.error)));
    },
  },
  {
    package: "@stomp/stompjs",
    what: "the function webSocketFactory",
    source: "url provider",
    classes: BOTH,
    call: async (hook, app) => {
      const origin = await sessionOrigin("@stomp/stompjs");
      const client = new StompClient({
        webSocketFactory: () => {
          hook();
          return new UndiciWebSocket(origin.replace(/^http/, "ws"), ["v12.stomp"]) as unknown as WebSocket;
        },
        reconnectDelay: 0,
      });
      client.onConnect = app.done;
      client.onWebSocketError = app.failed;
      client.activate();
    },
  },
  phoenixFunction("@supabase/phoenix", supabasePhoenix.Socket),
  {
    package: "@supabase/postgrest-js",
    what: "the option fetch",
    source: "transport send",
    classes: ["C009"],
    call: async (hook) => {
      const { error } = await new PostgrestClient(await httpOrigin("@supabase/postgrest-js"), {
        retry: false,
        fetch: (...input) => {
          hook();
          return fetch(...input);
        },
      })
        .from("t")
        .select();
      if (error) throw error;
      return "no error";
    },
  },
  {
    package: "@supabase/realtime-js",
    what: "the function accessToken",
    source: "auth callback",
    classes: ["C009"],
    // The client reports a failure of the function to its logger, and it connects with its last token.
    call: async (hook, app) => {
      const client = new RealtimeClient(`ws://${NOWHERE}`, {
        params: { apikey: "anon" },
        accessToken: () => Promise.resolve().then(() => text(hook)),
        logger: (kind: string, _message: string, value: unknown) => {
          if (kind === "error") app.failed(value);
        },
      });
      await client.setAuth();
      return "no error";
    },
  },
  { package: "apache-arrow", what: "an iterable of values", source: "remote function", classes: ["C003"], call: (hook) => vectorFromArray({ *[Symbol.iterator]() { yield text(hook); } } as unknown as string[], new Utf8()) },
  {
    package: "@aws-amplify/api-graphql",
    what: "the function headers",
    source: "auth callback",
    classes: BOTH,
    call: async (hook) => {
      const endpoint = await httpOrigin("graphql-request");
      amplifyCore.Amplify.configure({ API: { GraphQL: { endpoint, region: "us-east-1", defaultAuthMode: "apiKey", apiKey: "da2-wirelab" } } }, { API: { GraphQL: { headers: () => Promise.resolve({ "x-rig": text(hook) }) } } });
      const client = (generateClient as unknown as (params: object) => { graphql(options: object): Promise<unknown> })({ amplify: amplifyCore.Amplify });
      return client.graphql({ query: "{ a }" });
    },
  },
  {
    package: "birpc",
    what: "the function serialize",
    source: "transport send",
    classes: ["C003"],
    call: async (hook) => {
      const rpc = createBirpc<{ a(): void }>({}, { post: () => undefined, on: () => undefined, serialize: () => text(hook), timeout: 200 });
      await rpc.a.asEvent();
      return "no error";
    },
  },
  { package: "dns-packet", what: "a getter of a record", source: "remote function", classes: ["C003"], call: (hook) => dnsPacket.encode({ type: "query", questions: [{ type: "A", get name() { return text(hook); } }] }) },
  {
    package: "engine.io-client",
    what: "a transport of the app",
    source: "transport send",
    classes: BOTH,
    call: (hook, app) => {
      AppTransport.hook = hook;
      const client = new EngineSocket(`http://${NOWHERE}`, { transports: [AppTransport as unknown as TransportCtor] });
      client.on("open", app.done);
      client.on("error", app.failed);
    },
  },
  {
    package: "ethers",
    what: "the function getUrlFunc",
    source: "transport send",
    classes: ["C009"],
    call: async (hook) => {
      const request = new FetchRequest(await httpOrigin("ethers"));
      const send = request.getUrlFunc;
      request.getUrlFunc = async (...input) => {
        hook();
        return send(...input);
      };
      const provider = new JsonRpcProvider(request, Network.from(1), { staticNetwork: true, batchMaxCount: 1 });
      return provider.send("eth_rig", []);
    },
  },
  {
    package: "graphql-request",
    what: "the function requestMiddleware",
    source: "auth callback",
    classes: ["C009"],
    call: async (hook) =>
      new GraphQLClient(await httpOrigin("graphql-request"), {
        requestMiddleware: (request) => {
          hook();
          return request;
        },
      }).request("{ a }"),
  },
  {
    package: "graphql-ws",
    what: "the function connectionParams",
    source: "auth callback",
    classes: BOTH,
    call: async (hook, app) => {
      const url = (await sessionOrigin("graphql-ws")).replace(/^http/, "ws");
      const client = createGraphqlClient({ url, webSocketImpl: UndiciWebSocket, retryAttempts: 0, connectionParams: () => ({ token: text(hook) }) });
      client.on("connected", app.done);
      client.subscribe({ query: "subscription { a }" }, { next: () => undefined, error: app.failed, complete: () => undefined });
    },
  },
  {
    package: "mqtt",
    what: "the stream builder",
    source: "url provider",
    classes: ["C009"],
    call: (hook, app) => {
      const client = new MqttClient(
        () => {
          hook();
          app.done();
          return new (load("node:stream") as typeof import("node:stream")).PassThrough();
        },
        { reconnectPeriod: 0, connectTimeout: 200 },
      );
      client.on("error", app.failed);
    },
  },
  { package: "msgpackr", what: "the encoder of an extension", source: "remote function", classes: ["C003"], call: (hook) => {
      class AppValue {}
      addExtension({ Class: AppValue, type: 0x21, pack: () => Buffer.from(text(hook)), unpack: () => new AppValue() });
      return pack(new AppValue());
    } },
  {
    package: "partysocket",
    what: "the function url",
    source: "url provider",
    classes: ["C009"],
    call: async (hook, app) => {
      const url = (await sessionOrigin("partysocket")).replace(/^http/, "ws");
      const socket = new PartySocket(() => Promise.resolve().then(hook).then(() => url), [], { WebSocket: UndiciWebSocket, maxRetries: 0 });
      socket.addEventListener("open", app.done);
      socket.addEventListener("error", app.failed);
    },
  },
  phoenixFunction("phoenix", PhoenixSocket),
  {
    package: "protobufjs",
    what: "a getter of a message",
    source: "remote function",
    classes: ["C003"],
    call: (hook) => {
      const type = protobuf.parse('syntax = "proto3"; message Rig { string value = 1; }').root.lookupType("Rig");
      return type.encode({ get value() { return text(hook); } }).finish();
    },
  },
  {
    package: "pusher-js",
    what: "the authorizer of a private channel",
    source: "auth callback",
    classes: BOTH,
    call: async (hook, app) => {
      const { hostname, port } = new URL(await sessionOrigin("pusher-js"));
      const client = new Pusher("rig-key", {
        cluster: "mt1",
        wsHost: hostname,
        wsPort: Number(port),
        forceTLS: false,
        enabledTransports: ["ws"],
        enableStats: false,
        channelAuthorization: {
          customHandler: (_params: unknown, callback: (error: unknown, data: unknown) => void) => {
            hook();
            callback(null, { auth: "rig-key:signature" });
            app.done();
          },
        },
      } as unknown as ConstructorParameters<typeof Pusher>[1]);
      const channel = client.subscribe("private-rig");
      channel.bind("pusher:subscription_error", app.failed);
      client.connection.bind("error", app.failed);
    },
  },
  {
    package: "rxjs",
    what: "the function deserializer",
    source: "remote function",
    classes: ["C009"],
    call: async (hook, app) => {
      const client = sessionClients.find((one) => one.package === "rxjs");
      if (client === undefined) throw new Error("The table of the session clients has no rxjs.");
      const peer = await startSessionPeer(client);
      webSocket({
        url: peer.origin.replace(/^http/, "ws"),
        WebSocketCtor: UndiciWebSocket as unknown as typeof WebSocket,
        openObserver: { next: () => setTimeout(() => peer.connections[0]?.send("a"), 50) },
        deserializer: () => text(hook),
      }).subscribe({ next: app.done, error: app.failed });
    },
  },
  {
    package: "socket.io-client",
    what: "the function auth",
    source: "auth callback",
    classes: BOTH,
    call: async (hook, app) => {
      const client = io(await sessionOrigin("socket.io-client"), { transports: ["websocket"], reconnection: false, forceNew: true, auth: (send) => send({ token: text(hook) }) });
      client.on("connect", app.done);
      client.on("connect_error", app.failed);
    },
  },
  {
    package: "sockjs-client",
    what: "the function sessionId",
    source: "url provider",
    classes: BOTH,
    call: async (hook, app) => {
      const socket = new SockJS(await sessionOrigin("sockjs-client"), undefined, { transports: ["websocket"], sessionId: () => text(hook) }) as unknown as { onopen: unknown; onclose: unknown };
      socket.onopen = app.done;
      socket.onclose = app.failed;
    },
  },
  {
    package: "tus-js-client",
    what: "the function onBeforeRequest",
    source: "auth callback",
    classes: ["C009"],
    call: async (hook, app) => {
      const endpoint = await httpOrigin("tus-js-client");
      new Upload(Buffer.from("abc"), { endpoint, uploadDataDuringCreation: true, retryDelays: null, onBeforeRequest: hook, onSuccess: app.done, onError: app.failed }).start();
    },
  },
  {
    package: "undici",
    what: "a dispatcher of the app",
    source: "transport send",
    // The WebSocket API hides the cause of a failed connection, so the package has no case of C003.
    classes: ["C009"],
    call: async (hook, app) => {
      const dispatcher = new Agent().compose((dispatch) => (options, handler) => {
        hook();
        return dispatch(options, handler);
      });
      const socket = new UndiciWebSocket((await sessionOrigin("undici")).replace(/^http/, "ws"), { dispatcher });
      socket.onopen = app.done;
      socket.onerror = app.failed;
    },
  },
  {
    package: "ws",
    what: "the function finishRequest",
    source: "auth callback",
    classes: BOTH,
    call: (hook, app) => {
      const socket = new WsSocket(`ws://${NOWHERE}`, {
        finishRequest: (request) => {
          hook();
          request.end();
          app.done();
        },
      });
      // The control gets the refused connection after its success.
      socket.on("error", app.failed);
    },
  },
];

/** The error that a function of the app throws in a case of C003. */
const CAUSE = "rig cause";

/** The values that a function of the app throws, by the name of the catalog. */
const THROWN: Readonly<Record<string, unknown>> = { undefined: undefined, null: null, "0": 0, "a string": CAUSE };

/** The time in ms in which a client gives the failure to the app. It is longer than the time-outs of the table. */
const SIGNAL_MS = 2_500;

/** The first signal of one call. */
type Signal = { readonly kind: "done" } | { readonly kind: "failed"; readonly value: unknown } | { readonly kind: "none" };

/** This function makes the call of `one` with the function `hook`, and gives the first signal that the app gets. */
async function firstSignal(one: AppFunction, hook: () => void): Promise<Signal> {
  let settle: (signal: Signal) => void = () => undefined;
  const signal = new Promise<Signal>((resolve) => (settle = resolve));
  const failed = (value: unknown): void => settle({ kind: "failed", value });
  const done = (): void => settle({ kind: "done" });
  // A client with no event gives its result as the value of the call. A client with events gives undefined.
  const run = async (): Promise<void> => {
    const value = await one.call(hook, { failed, done });
    if (value === undefined) return;
    done();
  };
  void run().catch(failed);
  return Promise.race([signal, tick(SIGNAL_MS).then((): Signal => ({ kind: "none" }))]);
}

/** The name of the scenario with the function of `one` and the case `name`. */
const scenarioOf = (one: AppFunction, name: string): string => `${one.package} ${name}`;

/** The scenarios. The outcome of each one tells the signal, and the text of the error with its causes. */
export const scenarios: EscapeScenarios = Object.fromEntries(
  appFunctions.flatMap((one) =>
    ["returns", "an Error", ...Object.keys(THROWN)].map((name) => [
      scenarioOf(one, name),
      async () => {
        const signal = await firstSignal(one, () => {
          if (name === "an Error") throw new Error(CAUSE);
          if (name !== "returns") throw THROWN[name];
        });
        return { settled: signal.kind !== "none", outcome: signal.kind === "failed" ? `failed ${causeText(signal.value)}` : signal.kind };
      },
    ]),
  ),
);

/** This function runs one scenario. It gives the signal, or the exception that goes to the process and not to the app. */
async function signalText(one: AppFunction, name: string): Promise<string> {
  const { report } = await runScenario(import.meta.url, scenarioOf(one, name), { settleMs: 50 });
  if (report.fault !== undefined) throw new Error(report.fault);
  const outcome = report.outcome?.outcome ?? "none";
  if (outcome !== "none") return outcome;
  return report.escapes.length === 0 ? "none" : `escaped ${report.escapes.join(", ")}`;
}

/** The control of each target: the function of the app returns, and the call goes on. */
const returnControl = (one: AppFunction): SweepCase => ({ detail: `control: ${one.what} returns`, control: true, expected: ["done"], call: async () => [await signalText(one, "returns")] });

/** This function gives the targets `topic` of the functions with the class `classId`. */
const functionTargets = (classId: "C003" | "C009", topic: string, cases: (one: AppFunction) => readonly SweepCase[]): readonly ValueTarget[] =>
  appFunctions.filter((one) => one.classes.includes(classId)).map((one) => sweepTarget(one.package, topic, [returnControl(one), ...cases(one)]));

/** The targets of C003: the error that the app gets has the cause that the function of the app gives. */
export const functionCauseTargets: readonly ValueTarget[] = functionTargets("C003", "function-cause", (one) => [
  {
    dims: { step: "serializer of the app throws" },
    detail: `${one.what} throws an Error`,
    expected: ["the cause"],
    call: async () => {
      const text = await signalText(one, "an Error");
      return [text.includes(CAUSE) ? "the cause" : text];
    },
  },
]);

/** The kind of the text `signal`: the app gets a failure or a success, the exception goes to the process, or nothing occurs. */
const kindOf = (signal: string, carried: string): string => (signal.startsWith("escaped") ? (signal.includes(carried) ? "escaped with the value" : signal) : (signal.split(" ")[0] ?? ""));

/** This function opens a connection of `faye-websocket`, and gives the first event: `open`, or the text of the error. */
function fayeEvent(origin: string): Promise<string> {
  const { Client } = load("faye-websocket") as { readonly Client: new (url: string) => { onopen: unknown; onerror: unknown; close(): void } };
  const socket = new Client(origin.replace(/^http/, "ws"));
  return new Promise((resolve) => {
    socket.onopen = () => {
      resolve("open");
      socket.close();
    };
    socket.onerror = (event: { readonly message?: string }) => resolve(event.message ?? "an error with no message");
  });
}

/** The targets of C003 with a refused connection, for a client that takes no function of the app before its connection opens. */
export const refusedSocketTargets: readonly ValueTarget[] = [
  sweepTarget("faye-websocket", "refused-cause", [
    { detail: "control: the peer accepts the connection", control: true, expected: ["open"], call: async () => [await fayeEvent(await sessionOrigin("faye-websocket"))] },
    {
      dims: { state: "before connect", step: "catch-all drops the error" },
      detail: "a refused connection",
      expected: ["the cause ECONNREFUSED"],
      call: async () => {
        const peer = await startRecorder({ status: 200, headers: {}, body: "" });
        await peer.close();
        const event = await fayeEvent(peer.origin);
        return [event.includes("ECONNREFUSED") ? "the cause ECONNREFUSED" : event];
      },
    },
  ]),
];

/** The targets of C009: a thrown value that is not an `Error` has the same end as an `Error`. `functionCauseTargets` examines the end of an `Error`. */
export const thrownFunctionTargets: readonly ValueTarget[] = functionTargets("C009", "function-throws", (one) =>
  Object.entries(THROWN).map(([name, value]) => ({
    dims: { source: one.source, value: name },
    detail: `${one.what} throws ${name}`,
    expected: ["the end of an Error"],
    call: async () => {
      const [error, other] = [kindOf(await signalText(one, "an Error"), CAUSE), kindOf(await signalText(one, name), `${typeof value} ${String(value)}`)];
      return [error === other ? "the end of an Error" : `${other}, and an Error gives: ${error}`];
    },
  })),
);
