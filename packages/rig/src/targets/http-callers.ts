/**
 * One HTTP call of each HTTP client of the rig, as one table. A caller takes a base URL and the options of an app, and
 * makes one call. `startRecorder` gives the peer: it records each request, and answers with the reply that the
 * client accepts. Thus one table serves the probes of many classes: the headers, the URL, the credentials, the
 * options and the failures of a call.
 */
import { createRequire } from "node:module";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { createConnectTransport as createNodeTransport } from "@connectrpc/connect-node";
import { createConnectTransport } from "@connectrpc/connect-web";
import { HttpTransportType, HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { TracerProvider, InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { GrpcWebFetchTransport } from "@protobuf-ts/grpcweb-transport";
import { PostgrestClient } from "@supabase/postgrest-js";
import { createClient as createUrqlClient, fetchExchange } from "@urql/core";
import { AwsClient } from "aws4fetch";
import { FetchRequest, JsonRpcProvider, Network } from "ethers";
import { createClient as createHttpClient } from "graphql-http";
import { GraphQLClient } from "graphql-request";
import { Upload } from "tus-js-client";
import { createClient as createViemClient, http } from "viem";
import { concatBytes } from "../cuts.ts";
import { envelope, grpcWebTrailer, stringValue, unaryClient } from "./connect-web.ts";
import { unaryMethod } from "./protobuf-ts-grpcweb.ts";
import { suiteEntry } from "./sweep-cases.ts";

/** One request that the peer got. */
export interface RecordedRequest {
  readonly method: string;
  /** The path and the query, as the client wrote them. */
  readonly url: string;
  /** The names and the values of the fields, in turn, as the client wrote them. */
  readonly rawHeaders: readonly string[];
  readonly body: string;
  /** The bytes of the body. */
  readonly bytes: Uint8Array;
}

/** The reply of the peer to one request. */
export interface PeerReply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | Uint8Array;
}

/** What the peer does with a request: it gives the reply, cuts the connection, or stalls. */
export type PeerMode = "reply" | "cut before headers" | "cut mid-body" | "stall mid-body" | "stall before headers";

/** The input of one call of a client. */
export interface CallInput {
  /** The base URL of the call: the origin of the peer and a path. */
  readonly base: string;
  /** The headers that the app sets on the client, or on the call when the client has no headers of its own. */
  readonly headers?: Readonly<Record<string, string>>;
  /** The value that the call sends. The adapters of `adapter-http.ts` use it. A call with no value sends a fixed one. */
  readonly value?: unknown;
  /** The variables of a GraphQL call. */
  readonly variables?: Readonly<Record<string, unknown>>;
  /** The signal that aborts the call. */
  readonly signal?: AbortSignal;
  /** The count of the tries of a client that tries a request again by itself. The default is one. */
  readonly attempts?: number;
  /** The `fetch` function that the app gives to the client. */
  readonly fetch?: typeof fetch;
}

/** The parts of a call that a client takes from the app. */
export type CallPart = "headers" | "variables" | "signal" | "fetch";

/** One HTTP client of the rig, with its call. */
export interface HttpCaller {
  /** The npm name of the package. */
  readonly package: string;
  /** The parts of the input that the client takes. */
  readonly takes: readonly CallPart[];
  /** The path of the request for the path `base` of the base URL, by the documentation of the client. */
  readonly path: (base: string) => string;
  /** The reply that the client accepts. */
  readonly reply: PeerReply;
  /** This function makes one call. It resolves with a text of the result, or rejects with the error of the client. */
  readonly call: (input: CallInput) => Promise<string>;
}

/** The peer of the callers. */
export interface Recorder {
  readonly origin: string;
  readonly requests: readonly RecordedRequest[];
  /** The count of the requests with no end: the peer did not end the reply, and the client did not end the connection. */
  open(): number;
  close(): Promise<void>;
}

/** This function sends `reply` in the mode `mode`. */
function answer(response: ServerResponse, request: IncomingMessage, reply: PeerReply, mode: PeerMode): void {
  const body = Buffer.from(reply.body);
  if (mode === "stall before headers") return;
  if (mode === "cut before headers") {
    request.socket.destroy();
    return;
  }
  response.writeHead(reply.status, { ...reply.headers, "content-length": String(mode === "reply" ? body.length : body.length + 10) });
  if (mode === "reply") {
    response.end(body);
    return;
  }
  response.flushHeaders();
  response.write(body.subarray(0, body.length >> 1));
  if (mode === "cut mid-body") setTimeout(() => request.socket.destroy(), 20);
}

/** The reply to each request, or the function that makes it from the request. */
export type ReplySource = PeerReply | ((request: RecordedRequest) => PeerReply);

/**
 * This function starts a peer on a free port. It records each request, and answers with `reply` in the mode `mode`. The peer
 * holds its replies until it has `hold` requests. Then it answers them, with the last request first.
 */
export async function startRecorder(reply: ReplySource, mode: PeerMode = "reply", hold = 1): Promise<Recorder> {
  const requests: RecordedRequest[] = [];
  let open = 0;
  let held: (() => void)[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    open += 1;
    response.on("close", () => (open -= 1));
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const bytes = Buffer.concat(chunks);
      const recorded = { method: request.method ?? "", url: request.url ?? "", rawHeaders: request.rawHeaders, body: bytes.toString("utf8"), bytes };
      requests.push(recorded);
      held.push(() => answer(response, request, typeof reply === "function" ? reply(recorded) : reply, mode));
      if (held.length < hold) return;
      const ready = held.reverse();
      held = [];
      for (const one of ready) one();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    requests,
    open: () => open,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** This function gives each value of the field `name` of a request, in the order of the wire. The name has no case. */
export function fieldValues(request: RecordedRequest | undefined, name: string): string[] {
  const raw = request?.rawHeaders ?? [];
  return raw.filter((_, index) => index % 2 === 1 && raw[index - 1]?.toLowerCase() === name.toLowerCase());
}

/** This function gives a reply with the status 200 and the JSON text of `value`. */
export const jsonReply = (value: unknown): PeerReply => ({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(value) });

/** The reply of each GraphQL client. */
const GRAPHQL = jsonReply({ data: { a: 1 } });

/** The query of each GraphQL client. */
export const QUERY = "query Q($v: V) { a(v: $v) }";

/** The parts of `@apollo/client` that the caller uses. The package is a dependency of the GraphQL suite. */
export interface Apollo {
  readonly ApolloClient: new (options: object) => { query(options: object): Promise<{ readonly data?: unknown }>; stop(): void };
  readonly InMemoryCache: new () => object;
  readonly HttpLink: new (options: object) => object;
  readonly gql: (text: string) => object;
}

/** This function loads `@apollo/client` from the GraphQL suite, which installs it. */
export const loadApollo = (): Apollo => createRequire(suiteEntry)("@apollo/client") as Apollo;

/** This function gives the fields of `fields` that are not undefined. Thus a missing input is a missing key. */
const given = (fields: Readonly<Record<string, unknown>>): object => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

/** This function gives one ended span with the name `name` for the exporter. */
export function oneSpan(name: string): ReadableSpan {
  const memory = new InMemorySpanExporter();
  new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: memory })] }).getTracer("rig").startSpan(name).end();
  const [span] = memory.getFinishedSpans();
  if (span === undefined) throw new Error("The provider ended no span.");
  return span;
}

/** This function gives the text that a call sends: the value of `input`, or `text`. */
const sentText = (input: CallInput, text: string): string => (input.value === undefined ? text : (input.value as string));

/** This function makes one unary call on a transport of Connect. */
async function connectCall(transport: ReturnType<typeof createConnectTransport>, input: CallInput): Promise<string> {
  const reply = await unaryClient(transport).unary({ value: sentText(input, "x") }, given({ headers: input.headers, signal: input.signal }));
  return String(reply.value);
}

/** The reply of a unary call of Connect. */
const CONNECT: PeerReply = { status: 200, headers: { "content-type": "application/proto" }, body: stringValue("a") };

/** The path of the unary method on a base path. The transports remove the slash at the end of the base URL. */
const svcPath = (base: string): string => `${base.replace(/\/$/, "")}/test.Svc/Unary`;

/** The reply of a JSON-RPC call. */
const RPC = jsonReply({ jsonrpc: "2.0", id: 1, result: "0x1" });

/** This function gives the text of the result of a JSON-RPC call: a string as it is, and each other value as JSON. */
const resultText = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

/** The error text of the negotiate reply of the peer. */
const NEGOTIATE_ERROR = "the rig has no hub";

/** This function starts one hub connection. The peer refuses the negotiation with an error text, so the call ends there. */
async function hubStart(input: CallInput): Promise<string> {
  const hub = new HubConnectionBuilder()
    .withUrl(input.base, given({ transport: HttpTransportType.LongPolling, headers: input.headers }))
    .configureLogging(LogLevel.None)
    .build();
  try {
    await hub.start();
    return "started";
  } catch (error) {
    // The peer has no hub. The error text of its negotiate reply is the result of a correct call.
    if (error instanceof Error && error.message.includes(NEGOTIATE_ERROR)) return NEGOTIATE_ERROR;
    throw error;
  } finally {
    await hub.stop();
  }
}

/** This function sends one upload of `tus-js-client`. The peer answers the creation with the whole offset. */
function tusUpload(input: CallInput): Promise<string> {
  return new Promise((resolve, reject) => {
    const upload = new Upload(Buffer.from("rig"), {
      endpoint: input.base,
      retryDelays: [],
      uploadDataDuringCreation: true,
      ...(input.value === undefined ? {} : { metadata: { value: input.value as string } }),
      ...(input.headers === undefined ? {} : { headers: { ...input.headers } }),
      onSuccess: () => resolve("uploaded"),
      onError: reject,
    });
    input.signal?.addEventListener("abort", () => {
      upload.abort().then(() => reject(new Error("The app aborted the upload.")), reject);
    });
    upload.start();
  });
}

/** The table of the HTTP clients of the rig, in the order of their names. */
export const httpCallers: readonly HttpCaller[] = [
  {
    package: "@apollo/client",
    takes: ["headers", "variables", "signal", "fetch"],
    path: (base) => base,
    reply: GRAPHQL,
    call: async ({ base, headers, variables, signal, fetch: fetchFn }) => {
      const { ApolloClient, HttpLink, InMemoryCache, gql } = loadApollo();
      const client = new ApolloClient({ cache: new InMemoryCache(), link: new HttpLink(given({ uri: base, headers, fetch: fetchFn })) });
      try {
        const reply = await client.query({ query: gql(QUERY), variables, fetchPolicy: "no-cache", context: signal === undefined ? {} : { fetchOptions: { signal } } });
        return JSON.stringify(reply.data);
      } finally {
        client.stop();
      }
    },
  },
  {
    package: "@aws-sdk/client-s3",
    takes: ["signal"],
    path: (base) => `${base.replace(/\/$/, "")}/rig/?list-type=2`,
    reply: { status: 200, headers: { "content-type": "application/xml" }, body: '<?xml version="1.0"?><ListBucketResult><KeyCount>0</KeyCount></ListBucketResult>' },
    call: async ({ attempts = 1, base, signal, value }) => {
      const client = new S3Client({ endpoint: base, forcePathStyle: true, region: "us-east-1", maxAttempts: attempts, credentials: { accessKeyId: "id", secretAccessKey: "secret" } });
      try {
        const reply = await client.send(new ListObjectsV2Command({ Bucket: "rig", ...(value === undefined ? {} : { Prefix: value as string }) }), signal === undefined ? {} : { abortSignal: signal });
        return value === undefined ? `keys ${String(reply.KeyCount)}` : (reply.Prefix ?? "no prefix");
      } finally {
        client.destroy();
      }
    },
  },
  {
    package: "@connectrpc/connect-node",
    takes: ["headers", "signal"],
    path: svcPath,
    reply: CONNECT,
    call: (input) => connectCall(createNodeTransport({ baseUrl: input.base, httpVersion: "1.1" }), input),
  },
  {
    package: "@connectrpc/connect-web",
    takes: ["headers", "signal", "fetch"],
    path: svcPath,
    reply: CONNECT,
    call: (input) => connectCall(createConnectTransport({ baseUrl: input.base, useBinaryFormat: true, ...(input.fetch === undefined ? {} : { fetch: input.fetch }) }), input),
  },
  {
    package: "@microsoft/signalr",
    takes: ["headers"],
    path: (base) => `${base.replace(/\/$/, "")}/negotiate?negotiateVersion=1`,
    reply: jsonReply({ error: NEGOTIATE_ERROR }),
    call: hubStart,
  },
  {
    package: "@opentelemetry/exporter-trace-otlp-proto",
    takes: ["headers"],
    path: (base) => base,
    reply: { status: 200, headers: { "content-type": "application/x-protobuf" }, body: "" },
    call: async ({ attempts = 1, base, headers, value }) => {
      const exporter = new OTLPTraceExporter({ url: base, timeoutMillis: attempts * 2_000, ...(headers === undefined ? {} : { headers: { ...headers } }) });
      try {
        return await new Promise<string>((resolve, reject) => {
          exporter.export([oneSpan(value === undefined ? "rig" : (value as string))], ({ code, error }) => (code === 0 ? resolve("exported") : reject(error ?? new Error("The exporter gave no error."))));
        });
      } finally {
        await exporter.shutdown();
      }
    },
  },
  {
    package: "@protobuf-ts/grpcweb-transport",
    takes: ["headers", "signal", "fetch"],
    path: svcPath,
    reply: { status: 200, headers: { "content-type": "application/grpc-web+proto" }, body: concatBytes([envelope(0, stringValue("a")).bytes, grpcWebTrailer({ "grpc-status": "0" })]) },
    call: async (input) => {
      const { base, headers, signal, fetch: fetchFn } = input;
      const transport = new GrpcWebFetchTransport({ baseUrl: base, format: "binary", ...(fetchFn === undefined ? {} : { fetch: fetchFn }) });
      const { response } = await transport.unary(unaryMethod, { value: sentText(input, "x") }, transport.mergeOptions(given({ meta: headers, abort: signal })));
      return response.value;
    },
  },
  {
    package: "@supabase/postgrest-js",
    takes: ["headers", "signal", "fetch"],
    path: (base) => `${base.replace(/\/$/, "")}/rig?select=*`,
    reply: jsonReply([]),
    call: async ({ base, headers, signal, fetch: fetchFn, value }) => {
      const table = new PostgrestClient(base, given({ headers, fetch: fetchFn, retry: false })).from("rig");
      const query = value === undefined ? table.select() : table.insert({ value }).select();
      const { data } = await (signal === undefined ? query : query.abortSignal(signal)).throwOnError();
      return JSON.stringify(data);
    },
  },
  {
    package: "@urql/core",
    takes: ["headers", "variables", "signal", "fetch"],
    path: (base) => base,
    reply: GRAPHQL,
    call: async ({ base, headers, variables, signal, fetch: fetchFn }) => {
      const client = createUrqlClient({ url: base, exchanges: [fetchExchange], preferGetMethod: false, fetchOptions: given({ headers, signal }), ...(fetchFn === undefined ? {} : { fetch: fetchFn }) });
      const { data, error } = await client.query(QUERY, variables ?? {}, { requestPolicy: "network-only" }).toPromise();
      if (error !== undefined) throw error;
      return JSON.stringify(data);
    },
  },
  {
    package: "aws4fetch",
    takes: ["headers", "signal"],
    path: (base) => base,
    reply: jsonReply({ a: 1 }),
    call: async ({ attempts = 1, base, headers, signal, value }) => {
      const client = new AwsClient({ accessKeyId: "id", secretAccessKey: "secret", region: "us-east-1", service: "execute-api", retries: attempts - 1 });
      const reply = await client.fetch(base, given({ method: "POST", body: JSON.stringify(value === undefined ? {} : { value }), headers, signal }));
      return await reply.text();
    },
  },
  {
    package: "ethers",
    takes: ["headers"],
    path: (base) => base,
    reply: RPC,
    call: async ({ base, headers, value }) => {
      const request = new FetchRequest(base);
      request.timeout = 1_000;
      for (const [name, value] of Object.entries(headers ?? {})) request.setHeader(name, value);
      const provider = new JsonRpcProvider(request, Network.from(1), { staticNetwork: true, batchMaxCount: 1 });
      try {
        return resultText(await provider.send("eth_rig", value === undefined ? [] : [{ value }]));
      } finally {
        provider.destroy();
      }
    },
  },
  {
    package: "graphql-http",
    takes: ["headers", "variables", "signal", "fetch"],
    path: (base) => base,
    reply: GRAPHQL,
    call: ({ base, headers, variables, signal, fetch: fetchFn }) =>
      new Promise((resolve, reject) => {
        const client = createHttpClient({ url: base, ...(headers === undefined ? {} : { headers: { ...headers } }), ...(fetchFn === undefined ? {} : { fetchFn }) });
        let last = "no result";
        const dispose = client.subscribe({ query: QUERY, variables: { ...variables } }, { next: (value) => (last = JSON.stringify(value.data)), error: reject, complete: () => resolve(last) });
        signal?.addEventListener("abort", dispose);
      }),
  },
  {
    package: "graphql-request",
    takes: ["headers", "variables", "signal", "fetch"],
    path: (base) => base,
    reply: GRAPHQL,
    call: async ({ base, headers, variables, signal, fetch: fetchFn }) => JSON.stringify(await new GraphQLClient(base, given({ headers, signal, fetch: fetchFn })).request(QUERY, { ...variables })),
  },
  {
    package: "tus-js-client",
    takes: ["headers", "signal"],
    path: (base) => base,
    reply: { status: 201, headers: { "tus-resumable": "1.0.0", location: "/files/1", "upload-offset": "3" }, body: "" },
    call: tusUpload,
  },
  {
    package: "viem",
    takes: ["headers", "fetch"],
    path: (base) => base,
    reply: RPC,
    call: async ({ base, headers, fetch: fetchFn, value }) => {
      const client = createViemClient({ transport: http(base, { retryCount: 0, timeout: 1_000, ...(headers === undefined ? {} : { fetchOptions: { headers: { ...headers } } }), ...(fetchFn === undefined ? {} : { fetchFn }) }) });
      return resultText(await client.request((value === undefined ? { method: "eth_chainId" } : { method: "eth_rig", params: [{ value }] }) as { readonly method: "eth_chainId" }));
    },
  },
];
