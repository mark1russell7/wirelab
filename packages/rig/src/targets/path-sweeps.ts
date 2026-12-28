/**
 * The sweep of C047 on the call forms of a client: a client has more than one path to the same exchange, for example two
 * functions, two encodings or a stream. Each path gives the same values to the app, so each case of a target expects the
 * same text.
 */
import { Readable } from "node:stream";
import { GetObjectCommand, S3, type GetObjectCommandOutput } from "@aws-sdk/client-s3";
import { createConnectTransport as createNodeTransport, createGrpcTransport, createGrpcWebTransport as createNodeWebTransport } from "@connectrpc/connect-node";
import { createConnectTransport, createGrpcWebTransport } from "@connectrpc/connect-web";
import { GrpcWebFetchTransport } from "@protobuf-ts/grpcweb-transport";
import { Client as StompClient } from "@stomp/stompjs";
import { tableFromArrays, tableFromIPC, tableToIPC } from "apache-arrow";
import { AwsClient, AwsV4Signer } from "aws4fetch";
import { createBirpc } from "birpc";
import { JsonRpcProvider, Network, WebSocketProvider } from "ethers";
import { createClient as createGraphqlClient } from "graphql-ws";
import { PartySocket } from "partysocket";
import ReconnectingWebSocket from "partysocket/ws";
import { webSocket } from "rxjs/webSocket";
import { Upload, type UploadOptions } from "tus-js-client";
import { fetch as undiciFetch, pipeline as undiciPipeline, request as undiciRequest, stream as undiciStream, WebSocket as UndiciWebSocket } from "undici";
import { createClient as createViemClient, http, webSocket as viemWebSocket, type Transport as ViemTransport } from "viem";
import websocketNode from "websocket";
import { createWebSocketStream, WebSocket as WsSocket, WebSocketServer } from "ws";
import { concatBytes } from "../cuts.ts";
import { amplifyCall } from "./adapter-http.ts";
import { startEchoPeer, type EchoProtocol } from "./adapter.ts";
import { startGrpcPeer } from "./adapter-length-prefixed.ts";
import { amplifyValues } from "./amplify-realtime.ts";
import { codeName, envelope, grpcWebTrailer, stringValue, unaryClient } from "./connect-web.ts";
import { fieldValues, jsonReply, startRecorder, type PeerReply, type ReplySource } from "./http-callers.ts";
import { s3Client } from "./option-sweeps.ts";
import { unaryMethod } from "./protobuf-ts-grpcweb.ts";
import { sweepTarget, jsonText } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { waitAtMost } from "./until.ts";
import { faye } from "./websocket-clients.ts";

/** The time in ms in which a client gives each value of a case. */
const VALUES_MS = 4_000;

/** One path: its name and its call. */
type Path = readonly [detail: string, call: () => Promise<readonly string[]>];

/** This function gives the target of the paths of `name`. Each path gives `expected`. The first path is the control. */
const paths = (name: string, expected: readonly string[], [first, ...others]: readonly [Path, ...(readonly Path[])], pair?: string): ValueTarget => {
  const dims = pair === undefined ? {} : { pair };
  return sweepTarget(name, "paths", [
    { dims, detail: `control: ${first[0]}`, control: true, expected, call: first[1] },
    ...others.map(([detail, call]) => ({ dims, detail, expected, call })),
  ]);
};

/** This function runs `use` on an HTTP peer with the reply `reply`. */
async function onReply<T>(reply: ReplySource, use: (origin: string) => Promise<T>): Promise<T> {
  const peer = await startRecorder(reply);
  try {
    return await use(peer.origin);
  } finally {
    await peer.close();
  }
}

/** This function gives the text of the value of `call`, or the text that `failure` makes from its error. */
async function endOf(call: () => Promise<unknown>, failure: (error: Error & { readonly code?: unknown }) => string): Promise<string> {
  try {
    return String(await call());
  } catch (error) {
    return failure(error as Error);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The clients with a call on HTTP.

/** The path of the object that the S3 peer has. Each other object is not there. */
const OBJECT = "/rig/a";

/** The reply of the S3 peer. */
const s3Reply: ReplySource = ({ url }) =>
  url.startsWith(`${OBJECT}?`) || url === OBJECT
    ? { status: 200, headers: { etag: '"e"', "x-amz-meta-rig": "1" }, body: "é" }
    : { status: 404, headers: { "content-type": "application/xml" }, body: "<Error><Code>NoSuchKey</Code><Message>no key</Message></Error>" };

/** This function gives what `get` gives for an object, and for an object that is not there. */
const s3Path = (get: (origin: string, input: { readonly Bucket: string; readonly Key: string }) => Promise<GetObjectCommandOutput>, read: (body: NonNullable<GetObjectCommandOutput["Body"]>) => Promise<string>) => (): Promise<readonly string[]> =>
  onReply(s3Reply, async (origin) => {
    const one = await get(origin, { Bucket: "rig", Key: "a" });
    if (one.Body === undefined) throw new Error("The reply has no body.");
    return [
      `${await read(one.Body)} ${String(one.ETag)} ${jsonText(one.Metadata)}`,
      await endOf(() => get(origin, { Bucket: "rig", Key: "none" }), (error) => `${error.name} ${String((error as { readonly $metadata?: { readonly httpStatusCode?: number } }).$metadata?.httpStatusCode)}`),
    ];
  });

/** This function gives a client of S3 with one function for each operation. */
const s3All = (endpoint: string): S3 => new S3({ endpoint, forcePathStyle: true, region: "us-east-1", maxAttempts: 1, credentials: { accessKeyId: "id", secretAccessKey: "key" } });

/** This function reads a body as one text. */
const bodyText = (body: NonNullable<GetObjectCommandOutput["Body"]>): Promise<string> => body.transformToString();

/** This function reads a body from its stream. */
async function bodyChunks(body: NonNullable<GetObjectCommandOutput["Body"]>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of body as unknown as AsyncIterable<Buffer>) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const s3Target = paths(
  "@aws-sdk/client-s3",
  ['é "e" {"rig":"1"}', "NoSuchKey 404"],
  [
    ["the function send() of S3Client", s3Path((origin, input) => s3Client(origin).send(new GetObjectCommand(input)), bodyText)],
    ["the function getObject() of S3", s3Path((origin, input) => s3All(origin).getObject(input), bodyText)],
    [
      "the function getObject() of S3 with a callback",
      s3Path(
        (origin, input) =>
          new Promise((resolve, reject) => {
            s3All(origin).getObject(input, (error: unknown, output?: GetObjectCommandOutput) => {
              if (output === undefined) reject(error as Error);
              else resolve(output);
            });
          }),
        bodyText,
      ),
    ],
    ["the body as a stream", s3Path((origin, input) => s3Client(origin).send(new GetObjectCommand(input)), bodyChunks)],
  ],
);

/** The text that a Connect peer refuses. */
const REFUSED = "x";

/** The end marker of a gRPC-Web call that fails. */
const FAILED = grpcWebTrailer({ "grpc-status": "5", "grpc-message": "%C3%A9" });

/** This function gives the reply of a peer of Connect or gRPC-Web to a unary call, by the content type of the request. */
const svcReply: ReplySource = (request) => {
  const type = fieldValues(request, "content-type")[0] ?? "";
  const json = type.endsWith("json");
  const refused = request.bytes.at(json ? 1 : -1) === REFUSED.charCodeAt(0) || request.body.includes(`"${REFUSED}"`);
  const value = json ? Buffer.from('"é"') : stringValue("é");
  const headers = { "content-type": type, "x-rig": "1" };
  if (type.startsWith("application/grpc-web")) return { status: 200, headers, body: refused ? FAILED : concatBytes([envelope(0, value).bytes, grpcWebTrailer({ "grpc-status": "0" })]) };
  if (refused) return { status: 404, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ code: "not_found", message: "é" }) };
  return { status: 200, headers, body: value };
};

/** The text of the end of each call of Connect: a value with a header, and an error. */
const SVC_ENDS = ["é 1", "NotFound é"];

/** This function makes two unary calls on the transport of `make`: one that ends with a value, and one that the peer refuses. */
async function svcEnds(transport: Parameters<typeof unaryClient>[0]): Promise<readonly string[]> {
  const client = unaryClient(transport);
  let header = "";
  const call = async (value: string): Promise<string> => `${String((await client.unary({ value }, { onHeader: (headers: Headers) => (header = headers.get("x-rig") ?? "none") })).value)} ${header}`;
  return [await call("a"), await endOf(() => call(REFUSED), (error) => `${codeName(error.code)} ${String((error as { readonly rawMessage?: string }).rawMessage)}`)];
}

/** This function gives the path of a transport of Connect. */
const svcPath = (what: string, make: (baseUrl: string) => Parameters<typeof unaryClient>[0]): Path => [what, () => onReply(svcReply, (origin) => svcEnds(make(origin)))];

const connectTargets: readonly ValueTarget[] = [
  paths("@connectrpc/connect-node", SVC_ENDS, [
    svcPath("Connect with the binary form", (baseUrl) => createNodeTransport({ baseUrl, httpVersion: "1.1", useBinaryFormat: true })),
    svcPath("Connect with the JSON form", (baseUrl) => createNodeTransport({ baseUrl, httpVersion: "1.1", useBinaryFormat: false })),
    svcPath("gRPC-Web with the binary form", (baseUrl) => createNodeWebTransport({ baseUrl, httpVersion: "1.1", useBinaryFormat: true })),
    svcPath("gRPC-Web with the JSON form", (baseUrl) => createNodeWebTransport({ baseUrl, httpVersion: "1.1", useBinaryFormat: false })),
    [
      "gRPC on HTTP/2",
      async () => {
        const peer = await startGrpcPeer(({ body }) =>
          body.at(-1) === REFUSED.charCodeAt(0)
            ? { trailers: { "grpc-status": "5", "grpc-message": "%C3%A9" } }
            : { headers: { "x-rig": "1" }, body: envelope(0, stringValue("é")).bytes },
        );
        try {
          return await svcEnds(createGrpcTransport({ baseUrl: `http://${peer.authority}` }));
        } finally {
          await peer.stop();
        }
      },
    ],
  ]),
  paths("@connectrpc/connect-web", SVC_ENDS, [
    svcPath("Connect with the binary form", (baseUrl) => createConnectTransport({ baseUrl, useBinaryFormat: true })),
    svcPath("Connect with the JSON form", (baseUrl) => createConnectTransport({ baseUrl, useBinaryFormat: false })),
    svcPath("gRPC-Web with the binary form", (baseUrl) => createGrpcWebTransport({ baseUrl, useBinaryFormat: true })),
    svcPath("gRPC-Web with the JSON form", (baseUrl) => createGrpcWebTransport({ baseUrl, useBinaryFormat: false })),
  ]),
];

/** This function gives the reply of gRPC-Web with the text é or an error, in base64 for the text form. */
const webReply = (refused: boolean, text: boolean): PeerReply => {
  const body = refused ? grpcWebTrailer({ "grpc-status": "5", "grpc-message": "refused" }) : concatBytes([envelope(0, stringValue("é")).bytes, grpcWebTrailer({ "grpc-status": "0", "x-rig": "1" })]);
  return { status: 200, headers: { "content-type": `application/grpc-web${text ? "-text" : ""}+proto` }, body: text ? Buffer.from(body).toString("base64") : body };
};

/** This function gives the ends of two calls of `@protobuf-ts/grpcweb-transport` in the form `format`. */
const webEnds = async (format: "binary" | "text"): Promise<readonly string[]> => {
  const end = (refused: boolean): Promise<string> =>
    onReply(webReply(refused, format === "text"), (baseUrl) =>
      endOf(
        async () => {
          const transport = new GrpcWebFetchTransport({ baseUrl, format });
          const { response, trailers } = await transport.unary(unaryMethod, { value: "a" } as never, transport.mergeOptions({}));
          return `${(response as { readonly value: string }).value} ${String(trailers["x-rig"])}`;
        },
        (error) => `${String(error.code)} ${error.message}`,
      ),
    );
  return [await end(false), await end(true)];
};

/** The input of the signature of `aws4fetch`. The time is fixed, so the signature is fixed too. */
const signed = {
  method: "POST",
  headers: { "content-type": "text/plain", "x-rig": "1" },
  body: "é",
};
const signing = { service: "execute-api", region: "us-east-1", datetime: "20260101T000000Z" };
const keys = { accessKeyId: "id", secretAccessKey: "key" };
const SIGNED_URL = "https://a.example/p%20q?b=2&a=é";

/** This function gives the field `authorization` of the AWS signature of `url` by the class that signs. */
const signerText = async (url: string): Promise<string> => (await new AwsV4Signer({ ...signed, ...signing, ...keys, url }).sign()).headers.get("authorization") ?? "none";

/** This function gives the text of the comparison of a signature with the signature of the class that signs. */
const sameSignature = async (url: string, authorization: string | null | undefined): Promise<readonly string[]> => [authorization === (await signerText(url)) ? "the same signature" : `another signature: ${String(authorization)}`];

/** The client of `aws4fetch`. */
const aws = (): AwsClient => new AwsClient({ ...keys, service: signing.service, region: signing.region, retries: 0 });

const signatureTarget = paths("aws4fetch", ["the same signature"], [
  ["sign() with a URL", async () => sameSignature(SIGNED_URL, (await aws().sign(SIGNED_URL, { ...signed, aws: signing })).headers.get("authorization"))],
  ["sign() with a Request", async () => sameSignature(SIGNED_URL, (await aws().sign(new Request(SIGNED_URL, signed), { aws: signing })).headers.get("authorization"))],
  [
    "fetch() with a URL",
    async () => {
      const peer = await startRecorder({ status: 200, headers: {}, body: "" });
      try {
        const url = `${peer.origin}/p%20q?b=2&a=é`;
        await aws().fetch(url, { ...signed, aws: signing });
        return await sameSignature(url, fieldValues(peer.requests[0] ?? fail(), "authorization")[0]);
      } finally {
        await peer.close();
      }
    },
  ],
]);

/** This function throws for a peer with no request. */
function fail(): never {
  throw new Error("The peer got no request.");
}

/** This function runs one upload of three bytes, and gives the bytes that the peer has at the end. */
async function uploaded(source: () => Buffer | Readable, options: Partial<UploadOptions>): Promise<readonly string[]> {
  const kept: Uint8Array[] = [];
  const size = (): number => kept.reduce((sum, bytes) => sum + bytes.length, 0);
  const peer = await startRecorder(({ method, bytes }) => {
    kept.push(bytes);
    return { status: method === "POST" ? 201 : 204, headers: { location: "/files/1", "upload-offset": String(size()), "tus-resumable": "1.0.0" }, body: "" };
  });
  try {
    await new Promise<void>((resolve, reject) => {
      new Upload(source() as unknown as Blob, { endpoint: `${peer.origin}/files`, retryDelays: [], ...options, onSuccess: () => resolve(), onError: reject }).start();
    });
    return [Buffer.concat(kept).toString("utf8"), `length ${fieldValues(peer.requests[0] ?? fail(), "upload-length")[0] ?? "none"}`];
  } finally {
    await peer.close();
  }
}

/** The bytes of an upload. The second character has two bytes, so a chunk of two bytes cuts it. */
const UPLOAD = Buffer.from("aé!");

const uploadTarget = paths("tus-js-client", ["aé!", "length 4"], [
  ["the creation, and then one PATCH", () => uploaded(() => UPLOAD, {})],
  ["the data in the creation", () => uploaded(() => UPLOAD, { uploadDataDuringCreation: true })],
  ["chunks of two bytes", () => uploaded(() => UPLOAD, { chunkSize: 2 })],
  ["chunks of two bytes, with the first one in the creation", () => uploaded(() => UPLOAD, { chunkSize: 2, uploadDataDuringCreation: true })],
  ["a stream of the app", () => uploaded(() => Readable.from([UPLOAD]), { chunkSize: 2, uploadSize: 4 })],
]);

/** The reply of the peer of `undici`: a text with a header and a status. */
const undiciReply: ReplySource = ({ body }) => ({ status: 203, headers: { "x-rig": "1" }, body });

/** The request of each function of `undici`. */
const post = { method: "POST", headers: { "content-type": "text/plain" } } as const;

const undiciTarget = paths("undici", ["203 1 é"], [
  [
    "request()",
    () =>
      onReply(undiciReply, async (origin) => {
        const { statusCode, headers, body } = await undiciRequest(origin, { ...post, body: "é" });
        return [`${String(statusCode)} ${String(headers["x-rig"])} ${await body.text()}`];
      }),
  ],
  [
    "fetch()",
    () =>
      onReply(undiciReply, async (origin) => {
        const response = await undiciFetch(origin, { ...post, body: "é" });
        return [`${String(response.status)} ${String(response.headers.get("x-rig"))} ${await response.text()}`];
      }),
  ],
  [
    "stream()",
    () =>
      onReply(undiciReply, async (origin) => {
        const chunks: Buffer[] = [];
        let head = "";
        const { PassThrough } = await import("node:stream");
        const sink = new PassThrough().on("data", (chunk: Buffer) => chunks.push(chunk));
        await undiciStream(origin, { ...post, body: "é" }, ({ statusCode, headers }) => {
          head = `${String(statusCode)} ${String((headers as Readonly<Record<string, string>>)["x-rig"])}`;
          return sink;
        });
        return [`${head} ${Buffer.concat(chunks).toString("utf8")}`];
      }),
  ],
  [
    "pipeline()",
    () =>
      onReply(undiciReply, async (origin) => {
        const chunks: Buffer[] = [];
        let head = "";
        const duplex = undiciPipeline(origin, post, ({ statusCode, headers, body }) => {
          head = `${String(statusCode)} ${String((headers as Readonly<Record<string, string>>)["x-rig"])}`;
          return body;
        });
        duplex.end("é");
        for await (const chunk of duplex as AsyncIterable<Buffer>) chunks.push(chunk);
        return [`${head} ${Buffer.concat(chunks).toString("utf8")}`];
      }),
  ],
]);

// ---------------------------------------------------------------------------------------------------------------------
// The clients with a call on HTTP and on WebSocket.

/** The JSON-RPC method that the peer refuses. */
const REFUSED_METHOD = "rig_refuse";

/** One request of JSON-RPC. */
interface RpcRequest {
  readonly id: number;
  readonly method: string;
  readonly params?: readonly unknown[];
}

/** This function gives the response to one request: the first parameter, or an error of the application. */
const rpcOne = ({ id, method, params }: RpcRequest): object =>
  method === REFUSED_METHOD ? { jsonrpc: "2.0", id, error: { code: 3, message: "é", data: "0x01" } } : { jsonrpc: "2.0", id, result: params?.[0] ?? "0x1" };

/** This function gives the text of the response to a request or to a batch. */
const rpcText = (text: string): string => {
  const message = JSON.parse(text) as RpcRequest | readonly RpcRequest[];
  return JSON.stringify(Array.isArray(message) ? (message as readonly RpcRequest[]).map(rpcOne) : rpcOne(message as RpcRequest));
};

/** The protocol JSON-RPC on WebSocket. */
const rpcProtocol = (): EchoProtocol => ({ answer: (frame, out) => out.send(rpcText(frame.toString("utf8"))) });

/** The reply of JSON-RPC on HTTP. */
const rpcReply: ReplySource = ({ body }) => ({ ...jsonReply({}), body: rpcText(body) });

/** This function runs `use` on a WebSocket peer with the protocol `protocol`. */
async function onProtocol<T>(protocol: () => EchoProtocol, use: (origin: string) => Promise<T>): Promise<T> {
  const peer = await startEchoPeer(protocol);
  try {
    return await use(peer.wsOrigin);
  } finally {
    await peer.stop();
  }
}

/** The part of a provider of `ethers` that the target uses. */
type Provider = Pick<JsonRpcProvider, "send" | "destroy">;

/** This function gives the ends of two calls of a provider of `ethers`. */
async function providerEnds(provider: Provider): Promise<readonly string[]> {
  try {
    const [value, refused] = await Promise.all([
      provider.send("rig_echo", [{ value: "é" }]),
      endOf(() => provider.send(REFUSED_METHOD, []), (error) => `${String(error.code)} ${jsonText((error as { readonly error?: unknown }).error)}`),
    ]);
    return [jsonText(value), refused];
  } finally {
    provider.destroy();
  }
}

/** This function gives the ends of two calls of a client of `viem`. */
async function viemEnds(transport: ViemTransport): Promise<readonly string[]> {
  const client = createViemClient({ transport });
  const request = client.request as (input: object) => Promise<unknown>;
  const [value, refused] = await Promise.all([
    request({ method: "rig_echo", params: [{ value: "é" }] }),
    endOf(() => request({ method: REFUSED_METHOD, params: [] }), (error) => `${error.name} ${String(error.code)} ${String((error as { readonly details?: string }).details)}`),
  ]);
  const { getRpcClient } = client.transport as { readonly getRpcClient?: () => Promise<{ close(): void }> };
  (await getRpcClient?.())?.close();
  return [jsonText(value), refused];
}

/** The network of the providers. */
const network = Network.from(1);

const rpcTargets: readonly ValueTarget[] = [
  paths(
    "ethers",
    ['{"value":"é"}', 'UNKNOWN_ERROR {"code":3,"message":"é","data":"0x01"}'],
    [
      ["HTTP with one request for each call", () => onReply(rpcReply, (origin) => providerEnds(new JsonRpcProvider(origin, network, { staticNetwork: true, batchMaxCount: 1 })))],
      ["HTTP with a batch", () => onReply(rpcReply, (origin) => providerEnds(new JsonRpcProvider(origin, network, { staticNetwork: true })))],
      [
        "WebSocket",
        () =>
          onProtocol(rpcProtocol, (origin) => {
            const socket = new WsSocket(origin);
            socket.on("error", () => undefined);
            return providerEnds(new WebSocketProvider(() => socket as never, network, { staticNetwork: true }));
          }),
      ],
    ],
    "websocket vs http",
  ),
  paths(
    "viem",
    ['{"value":"é"}', "RpcRequestError 3 é"],
    [
      ["HTTP with one request for each call", () => onReply(rpcReply, (origin) => viemEnds(http(origin, { retryCount: 0 })))],
      ["HTTP with a batch", () => onReply(rpcReply, (origin) => viemEnds(http(origin, { retryCount: 0, batch: true })))],
      ["WebSocket", () => onProtocol(rpcProtocol, (origin) => viemEnds(viemWebSocket(origin, { reconnect: false, retryCount: 0 })))],
    ],
    "websocket vs http",
  ),
  paths(
    "@aws-amplify/api-graphql",
    ['{"a":["é",null,0]}'],
    [
      ["a query on HTTP", () => onReply(jsonReply({ data: { a: ["é", null, 0] } }), async (origin) => [await amplifyCall({ base: `${origin}/graphql` })])],
      ["a subscription on WebSocket", async () => (await amplifyValues([["é", null, 0]])).map((value) => `{"a":${value}}`)],
    ],
    "websocket vs http",
  ),
];

/** The protocol `graphql-transport-ws`: two results and the end. */
const graphqlProtocol = (): EchoProtocol => ({
  answer: (frame, out) => {
    const { type, id } = JSON.parse(frame.toString("utf8")) as { readonly type: string; readonly id?: string };
    if (type === "connection_init") out.send(JSON.stringify({ type: "connection_ack" }));
    if (type !== "subscribe") return;
    for (const a of ["é", null]) out.send(JSON.stringify({ id, type: "next", payload: { data: { a } } }));
    out.send(JSON.stringify({ id, type: "complete" }));
  },
});

/** This function runs `use` on a client of `graphql-ws`. */
const withGraphql = (use: (client: ReturnType<typeof createGraphqlClient>) => Promise<readonly string[]>): Promise<readonly string[]> =>
  onProtocol(graphqlProtocol, async (url) => {
    const client = createGraphqlClient({ url, webSocketImpl: UndiciWebSocket, retryAttempts: 0 });
    try {
      return await use(client);
    } finally {
      await client.dispose();
    }
  });

const graphqlTarget = paths("graphql-ws", ['{"data":{"a":"é"}}', '{"data":{"a":null}}', "the end"], [
  [
    "subscribe()",
    () =>
      withGraphql(
        (client) =>
          new Promise((resolve, reject) => {
            const values: string[] = [];
            client.subscribe({ query: "subscription { a }" }, { next: (value) => values.push(jsonText(value)), error: reject, complete: () => resolve([...values, "the end"]) });
          }),
      ),
  ],
  [
    "iterate()",
    () =>
      withGraphql(async (client) => {
        const values: string[] = [];
        for await (const value of client.iterate({ query: "subscription { a }" })) values.push(jsonText(value));
        return [...values, "the end"];
      }),
  ],
]);

/** This function gives the messages that two streams of `rxjs` give for `greeting`. */
const rxValues = (open: (url: string, push: (value: unknown) => void) => { unsubscribe(): void }): Promise<readonly string[]> =>
  onProtocol(
    () => ({ greet: (out) => ["é", { a: [null, 0] }].forEach((value) => out.send(JSON.stringify(value))), answer: () => undefined }),
    async (origin) => {
      const values: string[] = [];
      const subscription = open(origin, (value) => values.push(jsonText(value)));
      await waitAtMost(() => values.length >= 2, VALUES_MS);
      subscription.unsubscribe();
      return values;
    },
  );

/** This function gives a subject of `rxjs`. */
const rxSubject = (url: string): ReturnType<typeof webSocket<unknown>> => webSocket<unknown>({ url, WebSocketCtor: UndiciWebSocket as unknown as typeof WebSocket });

const rxTarget = paths("rxjs", ['"é"', '{"a":[null,0]}'], [
  ["a subscription of the subject", () => rxValues((url, push) => rxSubject(url).subscribe({ next: push, error: () => undefined }))],
  ["multiplex()", () => rxValues((url, push) => rxSubject(url).multiplex(() => "start", () => "stop", () => true).subscribe({ next: push, error: () => undefined }))],
]);

// ---------------------------------------------------------------------------------------------------------------------
// The clients that read frames.

/** This function sends the two messages of the frame cases on a socket of the peer. */
type Greet = (socket: WsSocket) => void;

/** Two messages, each in one frame. */
const whole: Greet = (socket) => {
  socket.send("rig é");
  socket.send(Uint8Array.of(1, 2, 3));
};

/** Two messages in fragments. The cut of the text is inside its last character. */
const fragments: Greet = (socket) => {
  const text = Buffer.from("rig é");
  socket.send(text.subarray(0, 5), { fin: false, binary: false });
  socket.send(text.subarray(5), { fin: true, binary: false });
  for (const byte of [1, 2, 3]) socket.send(Uint8Array.of(byte), { fin: byte === 3, binary: true });
};

/** The text of the two messages. */
const FRAMES = ["text rig é", "binary 010203"];

/** This function gives the text of a message. */
const frameText = (data: unknown): string =>
  typeof data === "string" ? `text ${data}` : `binary ${(data instanceof ArrayBuffer ? Buffer.from(data) : Buffer.from((data as Uint8Array).buffer, (data as Uint8Array).byteOffset, (data as Uint8Array).byteLength)).toString("hex")}`;

/** This function runs `open` on a peer that sends the frames of `greet`, and gives the two messages. `open` gives the function that ends the client. */
async function frames(greet: Greet, open: (url: string, push: (data: unknown) => void) => () => void, compressed = false): Promise<readonly string[]> {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1", perMessageDeflate: compressed ? { threshold: 0 } : false });
  await new Promise<void>((resolve) => server.on("listening", () => resolve()));
  server.on("connection", (socket) => {
    socket.on("error", () => undefined);
    greet(socket);
  });
  const values: string[] = [];
  const end = open(`ws://127.0.0.1:${String((server.address() as { readonly port: number }).port)}`, (data) => values.push(frameText(data)));
  try {
    await waitAtMost(() => values.length >= 2, VALUES_MS);
    return values;
  } finally {
    end();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** The events of a socket with the API of a browser. */
interface EventSocket {
  binaryType: string;
  onmessage: unknown;
  onerror: unknown;
  close(): void;
}

/** This function opens a socket with the API of a browser. */
const browserApi =
  (make: (url: string) => EventSocket) =>
  (url: string, push: (data: unknown) => void): (() => void) => {
    const socket = make(url);
    socket.binaryType = "arraybuffer";
    socket.onmessage = (event: { readonly data: unknown }) => push(event.data);
    socket.onerror = () => undefined;
    return () => socket.close();
  };

/** This function opens `ws` with its own events. */
const wsEvents = (url: string, push: (data: unknown) => void): (() => void) => {
  const socket = new WsSocket(url);
  socket.on("message", (data: Buffer, binary) => push(binary ? data : data.toString("utf8")));
  socket.on("error", () => undefined);
  return () => socket.terminate();
};

/** This function opens `websocket` with its class for Node.js. */
const nodeApi = (url: string, push: (data: unknown) => void): (() => void) => {
  const client = new websocketNode.client();
  let end: () => void = () => client.abort();
  client.on("connect", (connection) => {
    end = () => connection.drop();
    connection.on("message", (message) => push(message.type === "utf8" ? message.utf8Data : message.binaryData));
  });
  client.connect(url);
  return () => end();
};

const wsBrowser = browserApi((url) => new WsSocket(url) as unknown as EventSocket);
const w3c = browserApi((url) => new websocketNode.w3cwebsocket(url) as unknown as EventSocket);
const fayeBrowser = browserApi((url) => new faye.Client(url) as unknown as EventSocket);

const frameTargets: readonly ValueTarget[] = [
  paths("ws", FRAMES, [
    ["the events of Node.js, with whole messages", () => frames(whole, wsEvents)],
    ["the events of Node.js, with fragments", () => frames(fragments, wsEvents)],
    ["the events of Node.js, with compressed messages", () => frames(whole, wsEvents, true)],
    ["the events of a browser, with whole messages", () => frames(whole, wsBrowser)],
    ["the events of a browser, with fragments", () => frames(fragments, wsBrowser)],
    [
      "a stream of objects, with whole messages",
      () =>
        frames(whole, (url, push) => {
          const stream = createWebSocketStream(new WsSocket(url), { readableObjectMode: true });
          stream.on("data", push);
          stream.on("error", () => undefined);
          return () => void stream.destroy();
        }),
    ],
  ]),
  paths("websocket", FRAMES, [
    ["the class for Node.js, with whole messages", () => frames(whole, nodeApi)],
    ["the class for Node.js, with fragments", () => frames(fragments, nodeApi)],
    ["the class of a browser, with whole messages", () => frames(whole, w3c)],
    ["the class of a browser, with fragments", () => frames(fragments, w3c)],
  ]),
  paths("faye-websocket", FRAMES, [
    ["the events of a browser, with whole messages", () => frames(whole, fayeBrowser)],
    ["the events of a browser, with fragments", () => frames(fragments, fayeBrowser)],
    [
      "a stream, with whole messages",
      () =>
        frames(whole, (url, push) => {
          const client = new faye.Client(url) as unknown as NodeJS.ReadableStream & { close(): void };
          client.on("data", push);
          client.on("error", () => undefined);
          return () => client.close();
        }),
    ],
  ]),
  paths("partysocket", FRAMES, [
    ["the class of partysocket/ws", () => frames(whole, browserApi((url) => new ReconnectingWebSocket(url, [], { WebSocket: UndiciWebSocket }) as unknown as EventSocket))],
    ["the class PartySocket", () => frames(whole, browserApi((url) => new PartySocket({ host: new URL(url).host, room: "a", WebSocket: UndiciWebSocket }) as unknown as EventSocket))],
  ]),
];

/** The protocol of STOMP: each body goes back. A frame can come in more than one message, and the reply is a text or bytes. */
const stompProtocol = (binary: boolean) => (): EchoProtocol => {
  let kept = "";
  return {
    answer: (frame, out) => {
      kept += frame.toString("latin1");
      const send = (text: string): void => out.send(binary ? Buffer.from(text, "latin1") : Buffer.from(text, "latin1").toString("utf8"));
      for (let end = kept.indexOf("\0"); end >= 0; end = kept.indexOf("\0")) {
        const text = kept.slice(0, end).replace(/^\n+/, "");
        kept = kept.slice(end + 1);
        const field = (name: string): string => new RegExp(`\n${name}:(.*)`).exec(text)?.[1] ?? "";
        if (text.startsWith("CONNECT")) send("CONNECTED\nversion:1.2\nheart-beat:0,0\n\n\0");
        if (text.startsWith("SEND")) send(`MESSAGE\nsubscription:s\nmessage-id:1\ndestination:/rig\nnote:${field("note")}\n\n${text.slice(text.indexOf("\n\n") + 2)}\0`);
      }
    },
  };
};

/** This function gives the message that comes back to a client of STOMP with the options `options`. */
const stompValues = (binary: boolean, options: object): Promise<readonly string[]> =>
  onProtocol(stompProtocol(binary), async (origin) => {
    const client = new StompClient({ webSocketFactory: () => new WsSocket(origin, ["v12.stomp"]), reconnectDelay: 0, heartbeatIncoming: 0, heartbeatOutgoing: 0, ...options });
    const values: string[] = [];
    client.onConnect = () => {
      client.subscribe("/rig", (message) => values.push(`${String(message.headers["note"])} ${message.body}`), { id: "s" });
      client.publish({ destination: "/rig", headers: { note: "a:é" }, body: "é\nb" });
    };
    client.activate();
    await waitAtMost(() => values.length > 0, VALUES_MS);
    await client.deactivate({ force: true });
    return values;
  });

const stompTarget = paths("@stomp/stompjs", ["a:é é\nb"], [
  ["text messages", () => stompValues(false, {})],
  ["binary messages of the peer", () => stompValues(true, {})],
  ["binary messages of the client", () => stompValues(false, { forceBinaryWSFrames: true })],
  ["the frame of the client in parts", () => stompValues(false, { splitLargeFrames: true, maxWebSocketChunkSize: 16 })],
]);

// ---------------------------------------------------------------------------------------------------------------------
// The libraries with no connection of their own.

/** The bytes of a table with two columns. */
const arrow = (format: "stream" | "file"): Uint8Array => tableToIPC(tableFromArrays({ n: Int32Array.of(1, -2), t: ["é", ""] }), format);

/** This function gives the rows of the table that `apache-arrow` reads from `source`. */
const rows = async (source: unknown): Promise<readonly string[]> => (await tableFromIPC(source as Promise<Uint8Array>)).toArray().map((row: unknown) => jsonText(row));

/** This function gives the chunks of `bytes`. Each chunk has seven bytes, so a chunk ends inside a message. */
async function* chunksOf(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += 7) yield await Promise.resolve(bytes.slice(at, at + 7));
}

const arrowTarget = paths("apache-arrow", ['{"n":1,"t":"é"}', '{"n":-2,"t":""}'], [
  ["the bytes of a stream", () => rows(arrow("stream"))],
  ["the bytes of a file", () => rows(arrow("file"))],
  ["a promise of the bytes", () => rows(Promise.resolve(arrow("stream")))],
  ["the bytes in chunks", () => rows(chunksOf(arrow("stream")))],
  ["a stream of Node.js with bytes", () => rows(Readable.from(chunksOf(arrow("stream")), { objectMode: false }))],
  ["a stream of Node.js with objects", () => rows(Readable.from(chunksOf(arrow("stream"))))],
  ["a response of fetch()", () => onReply({ status: 200, headers: { "content-type": "application/vnd.apache.arrow.stream" }, body: arrow("stream") }, async (origin) => rows(await fetch(origin)))],
  ["a promise of a response of fetch()", () => onReply({ status: 200, headers: { "content-type": "application/vnd.apache.arrow.stream" }, body: arrow("stream") }, (origin) => rows(fetch(origin)))],
]);

/** The functions of the peer of `birpc`. */
interface PeerFunctions {
  echo(value: unknown): unknown;
  refuse(): unknown;
}

/** The part of a `birpc` client that the target uses. */
type Birpc = ReturnType<typeof createBirpc<PeerFunctions, object>>;

/** One call of a function of the peer. */
type BirpcCall = (client: Birpc, method: keyof PeerFunctions, args: readonly unknown[]) => unknown;

/** This function gives the ends of two calls of `birpc`. The messages are JSON texts, or objects as they are. */
async function birpcEnds(call: BirpcCall, text = true): Promise<readonly string[]> {
  let toPeer: (data: unknown) => void = () => undefined;
  let toClient: (data: unknown) => void = () => undefined;
  const codec = text ? { serialize: (value: unknown): string => JSON.stringify(value), deserialize: (one: string): unknown => JSON.parse(one) as unknown } : {};
  const refuse = (): never => {
    throw new Error("é");
  };
  const peer = createBirpc<object, PeerFunctions>({ echo: (value) => value, refuse }, { ...codec, post: (data: unknown) => queueMicrotask(() => toClient(data)), on: (run) => (toPeer = run) });
  const client = createBirpc<PeerFunctions, object>({}, { ...codec, post: (data: unknown) => queueMicrotask(() => toPeer(data)), on: (run) => (toClient = run) });
  try {
    // JSON has no form of an `Error`, so the case reads only that the call rejects.
    return [jsonText(await call(client, "echo", ["é"])), await endOf(async () => call(client, "refuse", []), () => "rejects")];
  } finally {
    client.$close();
    peer.$close();
  }
}

const birpcTarget = paths("birpc", ['"é"', "rejects"], [
  ["a function of the proxy", () => birpcEnds((client, method, args) => (client[method] as (...all: readonly unknown[]) => unknown)(...args))],
  ["$call()", () => birpcEnds((client, method, args) => client.$call(method, ...(args as [])))],
  ["$callOptional()", () => birpcEnds((client, method, args) => client.$callOptional(method, ...(args as [])))],
  ["$callRaw()", () => birpcEnds((client, method, args) => client.$callRaw({ method, args: [...args] }))],
  ["a function of the proxy, with no serializer", () => birpcEnds((client, method, args) => (client[method] as (...all: readonly unknown[]) => unknown)(...args), false)],
]);

/** The targets of C047: each path of a client gives the same values. */
export const callPathTargets: readonly ValueTarget[] = [
  s3Target,
  ...connectTargets,
  paths("@protobuf-ts/grpcweb-transport", ["é 1", "NOT_FOUND refused"], [
    ["the binary form", () => webEnds("binary")],
    ["the text form", () => webEnds("text")],
  ]),
  signatureTarget,
  uploadTarget,
  undiciTarget,
  ...rpcTargets,
  graphqlTarget,
  rxTarget,
  ...frameTargets,
  stompTarget,
  arrowTarget,
  birpcTarget,
];
