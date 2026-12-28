/**
 * The targets of C052 on the other clients of the rig: one call of each client with the options or the value of an app.
 * Each call operates in memory. A client that connects uses a port with no server, and the call closes it at once.
 *
 * Each target has 3 cases. The control tells that the call ends with no error. The next case compares the shape of
 * the input before and after the call. The last case freezes the input, as an app does with a constant object.
 */
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { create, toBinary } from "@bufbuild/protobuf";
import { StructSchema } from "@bufbuild/protobuf/wkt";
import { createConnectTransport as createNodeTransport } from "@connectrpc/connect-node";
import { createConnectTransport } from "@connectrpc/connect-web";
import { Client as GrpcClient, credentials } from "@grpc/grpc-js";
import { HttpTransportType, HubConnectionBuilder } from "@microsoft/signalr";
import { encode } from "@msgpack/msgpack";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { GrpcWebFetchTransport } from "@protobuf-ts/grpcweb-transport";
import { Client as StompClient } from "@stomp/stompjs";
import { PostgrestClient } from "@supabase/postgrest-js";
import { createClient as createUrqlClient, fetchExchange } from "@urql/core";
import { tableFromArrays } from "apache-arrow";
import { AwsClient } from "aws4fetch";
import { createBirpc } from "birpc";
import { serialize } from "bson";
import { Socket as EngineSocket } from "engine.io-client";
import { Transaction } from "ethers";
import { createClient as createHttpClient } from "graphql-http";
import { GraphQLClient } from "graphql-request";
import { createClient as createWsClient } from "graphql-ws";
import Hls from "hls.js";
import { Packr } from "msgpackr";
import PartySocket from "partysocket";
import protobuf from "protobufjs";
import pusherModule from "pusher-js";
import { webSocket } from "rxjs/webSocket";
import { io } from "socket.io-client";
import SockJS from "sockjs-client";
import { Client as UndiciClient } from "undici";
import { encodeFunctionData } from "viem";
import websocketNode from "websocket";
import WebSocket from "ws";
import { outcomeOf } from "../outcome.ts";
import { amplifyCall } from "./adapter-http.ts";
import { supabasePhoenix } from "./adapter-json-ws.ts";
import { jsonReply, loadApollo, startRecorder } from "./http-callers.ts";
import { readManifest, rigPackageDir } from "./strict-layouts.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each call in memory, in milliseconds. */
const LIMIT_MS = 5_000;

/** The value of a call that ends with no error. */
export const RETURNS = "the call returns";

/** The value of an input with the same shape before and after the call. */
export const UNCHANGED = "input unchanged";

/**
 * This function gives the lines of the shape of `value`: the path and the value of each own property. An
 * instance of a class gives only its path. A client can keep its state in an instance that the app gives it.
 */
export function shapeOf(value: unknown, path = "input"): string[] {
  if (Array.isArray(value)) return [`${path}: ${String(value.length)} items`, ...value.flatMap((one, index) => shapeOf(one, `${path}[${String(index)}]`))];
  if (typeof value === "object" && value !== null) {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return [`${path}: an instance`];
    return [`${path}: an object`, ...Object.entries(value).flatMap(([key, one]) => shapeOf(one, `${path}.${key}`))];
  }
  return [`${path}: ${typeof value === "function" ? "a function" : `${typeof value} ${String(value)}`}`];
}

/** This function gives the path of a line of a shape. */
const pathOf = (line: string): string => line.slice(0, line.indexOf(": "));

/** This function gives the lines of `lines` that are not inside the value of a different line. */
const outermost = (lines: readonly string[]): string[] =>
  lines.filter((line) => !lines.some((other) => pathOf(line).startsWith(`${pathOf(other)}.`) || pathOf(line).startsWith(`${pathOf(other)}[`)));

/**
 * This function gives `input unchanged`, or the lines of the shape that the call added or removed. A new object gives
 * one line, and not a line for each of its properties.
 */
export function shapeChange(before: readonly string[], after: readonly string[]): string {
  const added = outermost(after.filter((line) => !before.includes(line))).map((line) => `added ${line}`);
  const removed = outermost(before.filter((line) => !after.includes(line))).map((line) => `removed ${line}`);
  return added.length + removed.length === 0 ? UNCHANGED : [...added, ...removed].join(", ");
}

/** This function freezes each plain object and each array of `value`, and gives `value`. An instance of a class stays as it is. */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return value;
  Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

/** This function gives the target of one call. `make` gives a new input, and `call` gives it to the client. */
function inputTarget<Input extends object>(name: string, what: string, make: () => Input, call: (input: Input) => unknown, input: "options object" | "state object" = "options object"): ValueTarget {
  const one = (detail: string, expected: readonly string[], run: () => Promise<readonly string[]>, control = false): ValueCase => ({
    dims: { input },
    detail: `${input} | ${what} | ${detail}`,
    ...(control ? { control: true } : {}),
    expected,
    run: () => outcomeOf(run, LIMIT_MS),
  });
  return {
    id: `${name}/input`,
    package: name,
    version: readManifest(rigPackageDir(name)).version,
    cases: [
      one("the call", [RETURNS], async () => {
        await call(make());
        return [RETURNS];
      }, true),
      one("the shape of the input", [RETURNS, UNCHANGED], async () => {
        const value = make();
        const before = shapeOf(value);
        await call(value);
        return [RETURNS, shapeChange(before, shapeOf(value))];
      }),
      one("a frozen input", [RETURNS], async () => {
        await call(deepFreeze(make()));
        return [RETURNS];
      }),
    ],
  };
}

/** The class `Pusher`. The CommonJS build gives it as the default export. */
const Pusher = pusherModule as unknown as typeof pusherModule.default;

/** The address of a port with no server. */
const HOST = "127.0.0.1:9";

/** This function gives a `fetch` that answers each request with the JSON text `body`. */
const replies = (body: string): typeof fetch => () => Promise.resolve(new Response(body, { headers: { "content-type": "application/json" } }));

/** The functions of `faye-websocket` that the target uses. The package has no types. */
interface FayeWebSocket {
  readonly Client: new (url: string, protocols: readonly string[], options: object) => { on(name: string, listener: () => void): void; close(): void };
}
const faye = createRequire(import.meta.url)("faye-websocket") as FayeWebSocket;

/** This function does nothing. It is the listener of an event that a case does not examine. */
const ignore = (): void => undefined;

/** The targets of one call of each client, in the order of the names. */
export const inputOptionTargets: readonly ValueTarget[] = [
  inputTarget("@apollo/client", "the variables and the context of a query", () => ({ variables: { b: { c: 1 }, a: [1, 2] }, context: { headers: { a: "b" } }, fetchPolicy: "no-cache" }), (input) => {
    const { ApolloClient, gql, HttpLink, InMemoryCache } = loadApollo();
    return new ApolloClient({ cache: new InMemoryCache(), link: new HttpLink({ uri: `http://${HOST}`, fetch: replies('{"data":{"a":1}}') }) }).query({ query: gql("{ a }"), ...input });
  }),
  inputTarget("@aws-amplify/api-graphql", "the variables and the headers of a query", () => ({ variables: { b: { c: 1 }, a: [1, 2] }, headers: { "x-rig": "1" } }), async (input) => {
    const peer = await startRecorder(jsonReply({ data: { a: 1 } }));
    try {
      await amplifyCall({ ...input, base: peer.origin });
    } finally {
      await peer.close();
    }
  }),
  inputTarget(
    "@aws-sdk/client-s3",
    "GetObjectCommand",
    () => ({ Bucket: "wirelab", Key: "a/b", ResponseContentType: "text/plain" }),
    async (input) => {
      const client = new S3Client({
        region: "us-east-1",
        credentials: { accessKeyId: "id", secretAccessKey: "secret" },
        requestHandler: { handle: () => Promise.resolve({ response: { statusCode: 200, headers: {}, body: Readable.from([]) } }) } as never,
      });
      await client.send(new GetObjectCommand(input));
      client.destroy();
    },
  ),
  inputTarget(
    "@bufbuild/protobuf",
    "create and toBinary of a message",
    () => ({ fields: { a: { kind: { case: "numberValue" as const, value: 1 } } } }),
    (input) => toBinary(StructSchema, create(StructSchema, input as never)),
    "state object",
  ),
  inputTarget("@connectrpc/connect-node", "createConnectTransport", () => ({ baseUrl: `http://${HOST}`, httpVersion: "1.1" as const, nodeOptions: { headers: { a: "b" } }, interceptors: [] }), (input) => createNodeTransport(input)),
  inputTarget("@connectrpc/connect-web", "createConnectTransport", () => ({ baseUrl: `http://${HOST}`, interceptors: [], jsonOptions: { ignoreUnknownFields: false } }), (input) => createConnectTransport(input)),
  inputTarget("@grpc/grpc-js", "new Client", () => ({ "grpc.max_receive_message_length": 1024, interceptors: [] }), (input) => new GrpcClient(HOST, credentials.createInsecure(), input).close()),
  inputTarget("@microsoft/signalr", "withUrl", () => ({ transport: HttpTransportType.WebSockets, headers: { a: "b" } }), (input) => new HubConnectionBuilder().withUrl(`http://${HOST}/hub`, input).build()),
  inputTarget("@msgpack/msgpack", "encode of a value", () => ({ b: [1, { c: null }], a: "text" }), (input) => encode(input, { sortKeys: true, ignoreUndefined: true }), "state object"),
  inputTarget("@opentelemetry/exporter-trace-otlp-proto", "new OTLPTraceExporter", () => ({ url: `http://${HOST}/v1/traces`, headers: { a: "b" } }), (input) => new OTLPTraceExporter(input).shutdown()),
  inputTarget("@protobuf-ts/grpcweb-transport", "new GrpcWebFetchTransport and mergeOptions", () => ({ baseUrl: `http://${HOST}`, meta: { a: "b" } }), (input) => new GrpcWebFetchTransport(input).mergeOptions({ meta: { c: "d" } })),
  inputTarget("@stomp/stompjs", "new Client", () => ({ brokerURL: `ws://${HOST}`, connectHeaders: { login: "a" }, reconnectDelay: 0 }), (input) => new StompClient(input)),
  inputTarget("@supabase/phoenix", "new Socket and the parameters of a channel", () => ({ options: { params: { a: "b" }, transport: WebSocket }, channel: { b: { c: 1 } } }), ({ options, channel }) => new supabasePhoenix.Socket(`ws://${HOST}/socket`, options as object).channel("room", channel).join()),
  inputTarget("@supabase/postgrest-js", "insert of rows", () => [{ id: 1, tags: ["a"] }, { id: 2, name: "b" }], (input) => new PostgrestClient(`http://${HOST}`, { fetch: replies("[]") }).from("rows").insert(input), "state object"),
  inputTarget("@urql/core", "the variables of a query", () => ({ b: { c: 1 }, a: [1, 2] }), (input) => createUrqlClient({ url: `http://${HOST}`, exchanges: [fetchExchange], fetch: replies('{"data":{"a":1}}'), preferGetMethod: false }).query("query ($a: [Int], $b: B) { a(a: $a, b: $b) }", input).toPromise(), "state object"),
  inputTarget("apache-arrow", "tableFromArrays", () => ({ a: [1, 2, 3], b: ["x", null, "y"] }), (input) => tableFromArrays(input), "state object"),
  inputTarget("aws4fetch", "the init of sign", () => ({ method: "POST", headers: { a: "b" }, body: "text", aws: { signQuery: false } }), (input) => new AwsClient({ accessKeyId: "id", secretAccessKey: "secret", region: "us-east-1", service: "s3" }).sign(`http://${HOST}/a`, input)),
  inputTarget("birpc", "createBirpc", () => ({ post: ignore, on: ignore, timeout: 10, eventNames: ["a"] }), (input) => createBirpc<Record<string, () => void>, Record<string, () => void>>({ a: ignore }, input as never).$close()),
  inputTarget("bson", "serialize of a document", () => ({ b: { c: [1, 2] }, a: null, d: undefined }), (input) => serialize(input, { ignoreUndefined: true, checkKeys: true }), "state object"),
  inputTarget("engine.io-client", "new Socket", () => ({ path: "/x", query: { a: "b" }, transports: ["websocket"], transportOptions: { websocket: { extraHeaders: { a: "b" } } } }), (input) => {
    const socket = new EngineSocket(`ws://${HOST}`, input);
    socket.on("error", ignore);
    socket.close();
  }),
  inputTarget("ethers", "Transaction.from", () => ({ to: "0x0000000000000000000000000000000000000001", nonce: 1, gasLimit: 21_000, chainId: 1, accessList: [{ address: "0x0000000000000000000000000000000000000002", storageKeys: [] }], type: 1 }), (input) => Transaction.from(input).unsignedSerialized, "state object"),
  inputTarget("faye-websocket", "new Client", () => ({ headers: { a: "b" }, ping: 1, maxLength: 1024 }), (input) => {
    const socket = new faye.Client(`ws://${HOST}`, ["a"], input);
    socket.on("error", ignore);
    socket.close();
  }),
  inputTarget("graphql-http", "createClient and subscribe", () => ({ query: "query ($a: Int) { a(a: $a) }", variables: { a: 1 }, extensions: { b: [1] } }), (input) => new Promise<void>((resolve, reject) => {
    createHttpClient({ url: `http://${HOST}`, fetchFn: replies('{"data":{"a":1}}') }).subscribe(input, { next: ignore, error: reject, complete: resolve });
  })),
  inputTarget("graphql-request", "request with an options object", () => ({ document: "query ($a: Int) { a(a: $a) }", variables: { a: 1 }, requestHeaders: { a: "b" } }), (input) => new GraphQLClient(`http://${HOST}`, { fetch: replies('{"data":{"a":1}}') }).request(input)),
  inputTarget("graphql-ws", "createClient", () => ({ url: `ws://${HOST}`, webSocketImpl: WebSocket, connectionParams: { a: "b" }, on: { closed: ignore }, retryAttempts: 0 }), (input) => createWsClient(input).dispose()),
  inputTarget("hls.js", "new Hls", () => ({ liveSyncDurationCount: 3, enableWorker: false, startPosition: -1 }), (input) => new Hls(input).destroy()),
  inputTarget("msgpackr", "new Packr", () => ({ useRecords: false, variableMapSize: true }), (input) => new Packr(input).pack({ a: 1 })),
  inputTarget("partysocket", "new PartySocket", () => ({ host: HOST, room: "rig", id: "rig-1", startClosed: true, query: { a: "b" } }), (input) => new PartySocket(input).close()),
  inputTarget("protobufjs", "Root.fromJSON", () => ({ nested: { M: { fields: { a: { type: "int32", id: 1, options: { deprecated: true } } } } } }), (input) => protobuf.Root.fromJSON(input).lookupType("M").encode({ a: 1 }).finish(), "state object"),
  inputTarget("pusher-js", "new Pusher", () => ({ cluster: "eu", wsHost: "127.0.0.1", wsPort: 9, forceTLS: false, enabledTransports: ["ws" as const], enableStats: false }), (input) => new Pusher("key", input).disconnect()),
  inputTarget("rxjs", "webSocket", () => ({ url: `ws://${HOST}`, protocol: ["a"], closeObserver: { next: ignore } }), (input) => webSocket(input)),
  inputTarget("socket.io-client", "io", () => ({ autoConnect: false, query: { a: "b" }, auth: { token: "a" } }), (input) => io(`http://${HOST}`, input).close()),
  inputTarget("sockjs-client", "new SockJS", () => ({ transports: ["xhr-polling"], timeout: 10 }), (input) => new SockJS(`http://${HOST}/s`, null, input).close()),
  inputTarget("undici", "new Client", () => ({ connect: { timeout: 10 }, headersTimeout: 10, pipelining: 1 }), (input) => new UndiciClient(`http://${HOST}`, input).close()),
  inputTarget("viem", "encodeFunctionData", () => ({ abi: [{ type: "function" as const, name: "f", stateMutability: "view" as const, inputs: [{ name: "a", type: "uint256[]" }], outputs: [] }], functionName: "f", args: [[1n, 2n]] }), (input) => encodeFunctionData(input as never), "state object"),
  inputTarget("websocket", "new w3cwebsocket", () => ({ headers: { a: "b" }, request: { family: 4 }, config: { maxReceivedFrameSize: 1024, tlsOptions: { rejectUnauthorized: false } } }), ({ headers, request, config }) => {
    const socket = new websocketNode.w3cwebsocket(`ws://${HOST}`, ["a"], undefined, headers, request, config);
    socket.onerror = ignore;
    socket.close();
  }),
  inputTarget("ws", "new WebSocket", () => ({ headers: { a: "b" }, perMessageDeflate: { threshold: 1 }, handshakeTimeout: 10 }), (input) => {
    const socket = new WebSocket(`ws://${HOST}`, ["a"], input);
    socket.on("error", ignore);
    socket.terminate();
  }),
];
