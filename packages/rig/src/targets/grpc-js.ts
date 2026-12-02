/**
 * The targets of `@grpc/grpc-js`: a gRPC unary call and a gRPC server stream over HTTP/2 with no TLS. A server of
 * `node:http2` sends the reply of a probe. The client is the real one, with a `grpc.Client` and no generated code.
 *
 * - The reply probes write each reply in the form of gRPC-web: one HTTP/1.1 response with the trailers in a body frame.
 *   The function `grpcReplyOf` changes it into a gRPC response: the trailer frame becomes the HTTP/2 trailers.
 * - The envelope targets send the bytes of a probe as the DATA frames, and then the trailers with `grpc-status` 0. A cut
 *   of the body thus keeps the trailers, as the cases `incomplete-message` of the Connect conformance suite do.
 *
 * The code of an outcome has the form of a Connect code name. Thus the judges of the reply probes compare the codes of
 * all targets.
 */
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { fromBinary } from "@bufbuild/protobuf";
import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import grpc from "@grpc/grpc-js";
import type { ScriptedReply } from "@mark1russell7/rigor-testkit/http";
import { concatBytes, type FramedStream } from "../cuts.ts";
import { outcomeOf, type Outcome } from "../outcome.ts";
import { callerSignal } from "./caller-signal.ts";
import { envelope, stringValue } from "./connect-web.ts";
import { connectCodeName } from "./protobuf-ts-grpcweb.ts";
import type { CallKind, CallOptions, EnvelopeTarget, ReplyTarget } from "./target.ts";

/** The package and the version of the targets. The version is the version that the workspace installs. */
export const GRPC_JS = { package: "@grpc/grpc-js", version: "1.14.7" } as const;

/** The time limit in ms of one call. */
const limitMs = 5_000;

/** The content type of a binary gRPC response. */
const GRPC = "application/grpc";

/** One gRPC response over HTTP/2. */
export interface GrpcReply {
  /** The HTTP status. */
  readonly status: number;
  /** The header fields, with lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  /** The bytes of the DATA frames. */
  readonly body: Uint8Array;
  /** The trailers. No value gives a response with no trailers: the last DATA frame ends the stream. */
  readonly trailers?: Readonly<Record<string, string>>;
  /** The headers end the stream: a response of the form "Trailers-Only" of gRPC. It has no body. */
  readonly trailersOnly?: boolean;
}

/** This function gives the bytes of a body of a scripted reply. */
function bodyBytes(body: ScriptedReply["body"]): Uint8Array {
  if (body === undefined) return new Uint8Array(0);
  const parts = typeof body === "string" || body instanceof Uint8Array ? [body] : body;
  return concatBytes(parts.map((part) => (typeof part === "string" ? new TextEncoder().encode(part) : part)));
}

/** This function gives the fields of the text of a trailer frame of gRPC-web: one `name: value` line for each field. */
function trailerFields(payload: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of new TextDecoder().decode(payload).split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) out[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return out;
}

/**
 * This function splits a body of gRPC-web into its message frames and its trailer frame. It gives `undefined` when the
 * body is not a sequence of whole frames, or when a frame comes after the trailer frame.
 */
function splitFrames(body: Uint8Array): { readonly data: Uint8Array; readonly trailers?: Record<string, string> } | undefined {
  const messages: Uint8Array[] = [];
  let trailers: Record<string, string> | undefined;
  let at = 0;
  while (at < body.length) {
    if (trailers !== undefined || body.length - at < 5) return undefined;
    const length = new DataView(body.buffer, body.byteOffset + at + 1, 4).getUint32(0, false);
    const end = at + 5 + length;
    if (end > body.length) return undefined;
    if ((body[at]! & 0x80) !== 0) trailers = trailerFields(body.subarray(at + 5, end));
    else messages.push(body.subarray(at, end));
    at = end;
  }
  return trailers === undefined ? { data: concatBytes(messages) } : { data: concatBytes(messages), trailers };
}

/**
 * This function changes a reply in the form of gRPC-web into a gRPC response over HTTP/2.
 * - The content type `application/grpc-web` becomes `application/grpc`, with the same codec suffix.
 * - The trailer frame of the body becomes the HTTP/2 trailers. A body with no trailer frame gives no trailers.
 * - An empty body with `grpc-status` in the fields gives a response of the form "Trailers-Only".
 * - A body that is not a sequence of whole frames, for example an HTML page, goes as it is, with no trailers.
 *
 * The target has no timing and no framing of HTTP/1.1, so a reply with one of those options gives an error.
 */
export function grpcReplyOf(reply: ScriptedReply): GrpcReply {
  for (const option of ["framing", "delayMs", "gapMs", "stopAfter"] as const) {
    if (reply[option] !== undefined) throw new Error(`The grpc-js targets have no reply option "${option}".`);
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(reply.fields ?? {})) headers[name.toLowerCase()] = value;
  const contentType = headers["content-type"];
  const web = contentType !== undefined && /^application\/grpc-web(?=$|[+;])/.test(contentType);
  if (web) headers["content-type"] = contentType.replace(/^application\/grpc-web/, GRPC);
  const status = reply.status ?? 200;
  const body = bodyBytes(reply.body);
  if (body.length === 0 && headers["grpc-status"] !== undefined) return { status, headers, body, trailersOnly: true };
  const frames = web ? splitFrames(body) : undefined;
  if (frames === undefined) return { status, headers, body };
  return frames.trailers === undefined ? { status, headers, body: frames.data } : { status, headers, body: frames.data, trailers: frames.trailers };
}

/** A gRPC server of `node:http2` that answers each request with one reply. */
interface GrpcServer {
  readonly target: string;
  close(): Promise<void>;
}

/** This function starts a server of `node:http2` on a free port of the loopback address. It answers each stream with `reply`. */
export async function startGrpcServer(reply: GrpcReply): Promise<GrpcServer> {
  const server = http2.createServer();
  const sessions = new Set<http2.ServerHttp2Session>();
  server.on("session", (session) => {
    sessions.add(session);
    session.on("close", () => sessions.delete(session));
    session.on("error", () => undefined);
  });
  server.on("stream", (stream: http2.ServerHttp2Stream) => {
    stream.on("error", () => undefined);
    const head = { ...reply.headers, ":status": reply.status };
    if (reply.trailersOnly === true) {
      stream.respond(head, { endStream: true });
      return;
    }
    const trailers = reply.trailers;
    stream.respond(head, { waitForTrailers: trailers !== undefined });
    if (trailers !== undefined) stream.on("wantTrailers", () => stream.sendTrailers(trailers));
    stream.end(Buffer.from(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    target: `127.0.0.1:${String(port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const session of sessions) session.destroy();
        server.close(() => resolve());
      }),
  };
}

/**
 * This function gives the Connect name of a status of `@grpc/grpc-js`, for example `PermissionDenied` for 7. A value
 * that is not a status gives its type and the start of its text, so a report shows it.
 */
export function grpcCodeName(code: unknown): string {
  const name = typeof code === "number" ? (grpc.status as unknown as Record<number, string | undefined>)[code] : undefined;
  return name === undefined ? `not a code (${typeof code}): ${String(code).slice(0, 40)}` : connectCodeName(name);
}

/** The serializer of a request: the request is the bytes of a `StringValue`. */
const serialize = (value: Buffer): Buffer => value;

/** The deserializer of a response: the text of a `StringValue`. A message that does not decode gives an error. */
const deserialize = (bytes: Buffer): string => fromBinary(StringValueSchema, bytes).value;

/** This function gives the metadata of a status as pairs. A binary value gives its base64 text. */
function metadataPairs(metadata: grpc.Metadata): (readonly [string, string])[] {
  return Object.entries(metadata.getMap()).map(([name, value]) => [name, typeof value === "string" ? value : value.toString("base64")] as const);
}

/**
 * This function makes one call of `kind` to a server that answers with `reply`. It gives the values and the trailers that
 * the caller got, or the error of the call. The option `timeoutMs` of the caller goes to the deadline of the call.
 */
export async function grpcJsCall(kind: CallKind, reply: GrpcReply, call?: CallOptions, limit: number = limitMs): Promise<Outcome> {
  const server = await startGrpcServer(reply);
  const client = new grpc.Client(server.target, grpc.credentials.createInsecure());
  try {
    return await outcomeOf(
      (signal) =>
        new Promise<{ values: string[]; trailers: (readonly [string, string])[] }>((resolve, reject) => {
          const caller = callerSignal(signal, call);
          const timeout = call?.timeoutMs;
          const options: grpc.CallOptions = timeout === undefined ? {} : { deadline: Date.now() + timeout };
          const request = Buffer.from(stringValue("x"));
          const values: string[] = [];
          let trailers: (readonly [string, string])[] = [];
          const finish = (error: grpc.ServiceError | null): void => {
            caller.stop();
            if (error === null) resolve({ values, trailers });
            else reject(error);
          };
          const made =
            kind === "unary"
              ? client.makeUnaryRequest("/test.Svc/Unary", serialize, deserialize, request, new grpc.Metadata(), options, (error, value) => {
                  if (value !== undefined) values.push(value);
                  finish(error);
                })
              : client.makeServerStreamRequest("/test.Svc/Stream", serialize, deserialize, request, new grpc.Metadata(), options);
          made.on("status", (status: grpc.StatusObject) => {
            trailers = metadataPairs(status.metadata);
          });
          if (kind === "stream") {
            made.on("data", (value: string) => values.push(value));
            made.on("error", (error: grpc.ServiceError) => finish(error));
            made.on("end", () => finish(null));
          }
          caller.signal.addEventListener("abort", () => made.cancel(), { once: true });
        }),
      limit,
      grpcCodeName,
    );
  } finally {
    client.close();
    await server.close();
  }
}

/** The trailers of a call that ends with success. */
const OK_TRAILERS = { "grpc-status": "0" } as const;

/** This function makes the target of one kind of call. It is an envelope target and a reply target. */
function target(id: string, kind: CallKind, valid: FramedStream): EnvelopeTarget & ReplyTarget {
  return {
    id,
    ...GRPC_JS,
    protocol: "grpc",
    call: kind,
    stream: () => valid,
    run: (bytes) => grpcJsCall(kind, { status: 200, headers: { "content-type": `${GRPC}+proto` }, body: bytes, trailers: OK_TRAILERS }),
    reply: (reply, call) => grpcJsCall(kind, grpcReplyOf(reply), call),
  };
}

/**
 * The targets of `@grpc/grpc-js`. The body of a gRPC response has no end marker: the trailers end it. Thus the valid
 * stream has only messages. The stream has 3 messages, so it has a middle frame.
 */
export const grpcJsTargets: readonly (EnvelopeTarget & ReplyTarget)[] = [
  target("grpc-js/unary", "unary", { frames: [envelope(0, stringValue("a"))] }),
  target("grpc-js/stream", "stream", { frames: [envelope(0, stringValue("a")), envelope(0, stringValue("b")), envelope(0, stringValue("c"))] }),
];
