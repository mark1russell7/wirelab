/**
 * The adapters of the clients with one HTTP request for each call. The call of each client is in `http-callers.ts`. This
 * module has the reply of the peer: it reads the value of a request and gives it back in the format of the client.
 */
import { fromBinary } from "@bufbuild/protobuf";
import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import * as amplifyCore from "@aws-amplify/core";
import { generateClient } from "@aws-amplify/api-graphql/internals";
import { escapeHtml } from "@mark1russell7/text";
import { concatBytes } from "../cuts.ts";
import type { Carries, EchoAdapter, WireOptions } from "./adapter.ts";
import { rpcEcho } from "./adapter-json-ws.ts";
import { envelope, grpcWebTrailer, stringValue } from "./connect-web.ts";
import { fieldValues, httpCallers, jsonReply, startRecorder, type CallInput, type HttpCaller, type PeerReply, type RecordedRequest } from "./http-callers.ts";

/** How the peer gives a value back to one client. */
interface HttpEcho {
  readonly package: string;
  readonly carries: Carries;
  /** The reply is JSON text. */
  readonly json: boolean;
  /** It is false when the client gives no value back, so the echo reads the request. The field is absent for each other client. */
  readonly matched?: boolean;
  /** This function gives the input of the call for `value`. */
  readonly input: (value: unknown) => Omit<CallInput, "base">;
  /** This function gives the reply to `request`. */
  readonly reply: (request: RecordedRequest) => PeerReply;
  /** This function gives the value of the echo from the result of the call and the requests of the peer. */
  readonly read: (result: string, requests: readonly RecordedRequest[]) => unknown;
}

/** The input of a client that takes its value in `value`. */
const asValue = (value: unknown): Omit<CallInput, "base"> => ({ value });

/** This function gives the echo of a GraphQL client: the variable `v` comes back as the field `a`. */
const graphqlEcho = (name: string): HttpEcho => ({
  package: name,
  carries: "json",
  json: true,
  input: (value) => ({ variables: { v: value } }),
  reply: ({ body }) => jsonReply({ data: { a: (JSON.parse(body) as { readonly variables?: { readonly v?: unknown } }).variables?.v } }),
  read: (result) => (JSON.parse(result) as { readonly a?: unknown }).a,
});

/** This function gives the field `value` of a JSON text. */
const valueField = (text: string): unknown => (JSON.parse(text) as { readonly value?: unknown }).value;

/** This function gives the echo of a JSON-RPC client on HTTP. */
const rpcHttpEcho = (name: string): HttpEcho => ({
  package: name,
  carries: "json",
  json: true,
  input: asValue,
  reply: ({ body }) => {
    const message = JSON.parse(body) as { readonly id: unknown } | readonly { readonly id: unknown }[];
    return jsonReply(Array.isArray(message) ? (message as readonly { readonly id: unknown }[]).map(rpcEcho) : rpcEcho(message as { readonly id: unknown }));
  },
  read: valueField,
});

/** This function gives the echo of a Connect client: the message of the request is the message of the reply. */
const connectEcho = (name: string): HttpEcho => ({
  package: name,
  carries: "text",
  json: false,
  input: asValue,
  reply: ({ bytes }) => ({ status: 200, headers: { "content-type": "application/proto" }, body: bytes }),
  read: (result) => result,
});

/** This function gives the texts of the string fields of a protobuf message, also in each nested message. */
export function protobufTexts(bytes: Uint8Array): string[] {
  const out: string[] = [];
  let at = 0;
  const varint = (): number => {
    let value = 0;
    for (let shift = 1; ; shift *= 128) {
      const byte = bytes[at++];
      if (byte === undefined) return Number.NaN;
      value += (byte & 0x7f) * shift;
      if (byte < 0x80) return value;
    }
  };
  const skips: Readonly<Record<number, () => unknown>> = { 0: varint, 1: () => (at += 8), 5: () => (at += 4) };
  while (at < bytes.length) {
    const type = varint() & 7;
    if (type === 2) {
      const length = varint();
      const part = bytes.subarray(at, (at += length));
      if (part.length !== length) return [];
      out.push(new TextDecoder().decode(part), ...protobufTexts(part));
    } else if (skips[type] === undefined) return [];
    else skips[type]();
  }
  return out;
}

/** The name of the start of each span of the echo. The peer uses it to find the name in the message. */
const SPAN = "rig-span:";

/** The echo of each HTTP client, in the order of the names. */
const echoes: readonly HttpEcho[] = [
  graphqlEcho("@apollo/client"),
  {
    package: "@aws-sdk/client-s3",
    carries: "text",
    json: false,
    input: asValue,
    reply: ({ url }) => ({
      status: 200,
      headers: { "content-type": "application/xml" },
      body: `<?xml version="1.0"?><ListBucketResult><Prefix>${escapeHtml(new URL(url, "http://peer.invalid").searchParams.get("prefix") ?? "")}</Prefix><KeyCount>0</KeyCount></ListBucketResult>`,
    }),
    read: (result) => result,
  },
  connectEcho("@connectrpc/connect-node"),
  connectEcho("@connectrpc/connect-web"),
  {
    package: "@opentelemetry/exporter-trace-otlp-proto",
    carries: "text",
    json: false,
    matched: false,
    input: (value) => ({ value: `${SPAN}${String(value)}` }),
    reply: () => ({ status: 200, headers: { "content-type": "application/x-protobuf" }, body: "" }),
    // The exporter gives no value back. The value of the echo is the name of the span in the request.
    read: (_result, requests) => requests.flatMap(({ bytes }) => protobufTexts(bytes)).find((one) => one.startsWith(SPAN))?.slice(SPAN.length),
  },
  {
    package: "@protobuf-ts/grpcweb-transport",
    carries: "text",
    json: false,
    input: asValue,
    reply: ({ bytes }) => ({
      status: 200,
      headers: { "content-type": "application/grpc-web+proto" },
      body: concatBytes([envelope(0, stringValue(fromBinary(StringValueSchema, bytes.subarray(5)).value)).bytes, grpcWebTrailer({ "grpc-status": "0" })]),
    }),
    read: (result) => result,
  },
  {
    package: "@supabase/postgrest-js",
    carries: "json",
    json: true,
    input: asValue,
    reply: ({ body }) => jsonReply([JSON.parse(body)]),
    read: (result) => (JSON.parse(result) as readonly { readonly value?: unknown }[])[0]?.value,
  },
  graphqlEcho("@urql/core"),
  { package: "aws4fetch", carries: "json", json: true, input: asValue, reply: ({ body }) => jsonReply(JSON.parse(body)), read: valueField },
  rpcHttpEcho("ethers"),
  graphqlEcho("graphql-http"),
  graphqlEcho("graphql-request"),
  {
    package: "tus-js-client",
    carries: "text",
    json: false,
    matched: false,
    input: asValue,
    reply: () => ({ status: 201, headers: { "tus-resumable": "1.0.0", location: "/files/1", "upload-offset": "3" }, body: "" }),
    // The client gives no value back. The value of the echo is the metadata in the header of the request.
    read: (_result, requests) => {
      const [, text = ""] = (fieldValues(requests[0], "upload-metadata")[0] ?? "").split(" ");
      return Buffer.from(text, "base64").toString("utf8");
    },
  },
  rpcHttpEcho("viem"),
];

/** This function gives a reply with `rewrite` on its JSON text. */
const rewritten = (reply: PeerReply, json: boolean, rewrite: WireOptions["rewrite"]): PeerReply => (json && rewrite !== undefined ? { ...reply, body: rewrite(String(reply.body)) } : reply);

/** This function gives the adapter of the call `call` with the replies of `echo`. */
export function httpAdapter(echo: HttpEcho, call: HttpCaller["call"]): EchoAdapter {
  return {
    package: echo.package,
    via: "http",
    carries: echo.carries,
    matched: echo.matched ?? true,
    json: echo.json,
    open: async ({ rewrite, hold } = {}) => {
      const sent: Uint8Array[] = [];
      const peer = await startRecorder(
        (request) => {
          sent.push(request.bytes);
          return rewritten(echo.reply(request), echo.json, rewrite);
        },
        "reply",
        hold,
      );
      return { echo: async (value) => echo.read(await call({ base: `${peer.origin}/rig`, ...echo.input(value) }), peer.requests), sent, stop: () => peer.close() };
    },
  };
}

/** The part of the client of `@aws-amplify/api-graphql` that the adapter uses. */
interface AmplifyClient {
  graphql(options: object, headers?: object): Promise<{ readonly data?: unknown }>;
}

/** This function makes one GraphQL call of `@aws-amplify/api-graphql`, the package with the GraphQL client of `aws-amplify`. */
export async function amplifyCall({ base, headers, variables }: CallInput): Promise<string> {
  amplifyCore.Amplify.configure({ API: { GraphQL: { endpoint: base, region: "us-east-1", defaultAuthMode: "apiKey", apiKey: "da2-wirelab" } } });
  const client = (generateClient as unknown as (params: object) => AmplifyClient)({ amplify: amplifyCore.Amplify });
  try {
    return JSON.stringify((await client.graphql({ query: "query Q($v: V) { a(v: $v) }", variables }, headers)).data);
  } catch (error) {
    // The client rejects with a result that has the field `errors`, not with an `Error`.
    const [first] = (error as { readonly errors?: readonly Error[] }).errors ?? [];
    throw first ?? error;
  }
}

/** The adapters of the clients with one HTTP request for each call. */
export const httpAdapters: readonly EchoAdapter[] = [
  ...echoes.map((echo) => {
    const caller = httpCallers.find((one) => one.package === echo.package);
    if (caller === undefined) throw new Error(`The table of the HTTP callers has no client "${echo.package}".`);
    return httpAdapter(echo, caller.call);
  }),
  httpAdapter({ ...graphqlEcho("@aws-amplify/api-graphql"), package: "@aws-amplify/api-graphql" }, amplifyCall),
];
