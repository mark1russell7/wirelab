/**
 * The adapters of the gRPC clients: length-prefixed messages over HTTP/2. The peer is a server of `node:http2`. It
 * records each call, and its reply has the message of the request.
 */
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { fromBinary } from "@bufbuild/protobuf";
import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import { createGrpcTransport, Http2SessionManager } from "@connectrpc/connect-node";
import grpc from "@grpc/grpc-js";
import type { EchoAdapter } from "./adapter.ts";
import { stringValue, unaryClient } from "./connect-web.ts";

/** One call that the gRPC peer got. */
export interface GrpcCall {
  readonly headers: http2.IncomingHttpHeaders;
  /** The bytes of the body: the messages, each with its prefix. */
  readonly body: Uint8Array;
}

/** The reply of the gRPC peer to one call. */
export interface GrpcAnswer {
  readonly headers?: Readonly<Record<string, string | readonly string[]>>;
  readonly body?: Uint8Array;
  readonly trailers?: Readonly<Record<string, string>> | null;
}

/** A started gRPC peer. */
export interface GrpcPeer {
  readonly authority: string;
  readonly calls: readonly GrpcCall[];
  /** The count of the sessions that are open. */
  sessions(): number;
  /** The streams that are open, in the order of their start. */
  streams(): readonly http2.ServerHttp2Stream[];
  /** The count of the sessions that the peer accepted. */
  accepted(): number;
  /** This function ends each session with no warning. */
  cut(): void;
  stop(): Promise<void>;
}

/** This function writes the reply `answer` on `stream`. */
function write(stream: http2.ServerHttp2Stream, { headers = {}, body, trailers = {} }: GrpcAnswer): void {
  if (stream.destroyed) return;
  if (trailers === null) {
    // One field section that ends the stream: the form "Trailers-Only" of gRPC.
    stream.respond({ ":status": 200, "content-type": "application/grpc+proto", ...headers } as http2.OutgoingHttpHeaders, { endStream: true });
    return;
  }
  stream.respond({ ":status": 200, "content-type": "application/grpc+proto", ...headers } as http2.OutgoingHttpHeaders, { waitForTrailers: true });
  stream.on("wantTrailers", () => stream.sendTrailers({ "grpc-status": "0", ...trailers }));
  stream.end(body === undefined ? undefined : Buffer.from(body));
}

/** This function starts a gRPC peer. `answer` gives the reply to a call, or undefined for a call with no reply. */
export async function startGrpcPeer(answer: (call: GrpcCall) => GrpcAnswer | undefined, options: { readonly hold?: number; readonly settings?: http2.Settings } = {}): Promise<GrpcPeer> {
  const server = http2.createServer({ settings: options.settings ?? {} });
  const calls: GrpcCall[] = [];
  const sessions = new Set<http2.ServerHttp2Session>();
  const streams = new Set<http2.ServerHttp2Stream>();
  let accepted = 0;
  let held: (() => void)[] = [];
  server.on("session", (session) => {
    accepted += 1;
    sessions.add(session);
    session.on("close", () => sessions.delete(session));
    session.on("error", () => undefined);
  });
  server.on("stream", (stream: http2.ServerHttp2Stream, headers) => {
    const chunks: Buffer[] = [];
    streams.add(stream);
    stream.on("close", () => streams.delete(stream));
    stream.on("error", () => undefined);
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      const call: GrpcCall = { headers, body: Buffer.concat(chunks) };
      calls.push(call);
      const reply = answer(call);
      if (reply === undefined) return;
      held.push(() => write(stream, reply));
      if (held.length < (options.hold ?? 1)) return;
      const ready = held.reverse();
      held = [];
      for (const one of ready) one();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    authority: `127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    calls,
    sessions: () => sessions.size,
    streams: () => [...streams],
    accepted: () => accepted,
    cut: () => {
      for (const session of sessions) session.destroy();
    },
    stop: () =>
      new Promise((resolve) => {
        for (const session of sessions) session.destroy();
        server.close(() => resolve());
      }),
  };
}

/** The path of the unary method of the gRPC peer. */
export const UNARY = "/test.Svc/Unary";

/** The path of the server stream of the gRPC peer. */
const STREAM = "/test.Svc/Stream";

/** The options of one unary call of a gRPC client. */
export interface GrpcCallInput {
  readonly value?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** The callback of the headers of the reply. Only the client of Connect takes it. */
  readonly onHeader?: () => void;
}

/** A gRPC client with one unary method. */
export interface GrpcUnary {
  readonly package: string;
  /** This function makes a client on `authority`. The client stays open for the next call. */
  readonly connect: (authority: string) => GrpcConnection;
}

/** An open gRPC client. */
export interface GrpcConnection {
  /** This function makes one unary call. */
  call(input?: GrpcCallInput): Promise<string>;
  /** This function starts one server stream. `item` gets each message, and `end` gets the end or the error. It gives the cancel of the stream. */
  stream(item: (value: string) => void, end: (error?: unknown) => void): () => void;
  close(): void;
}

/** The unary call of `@grpc/grpc-js`. */
export const grpcJsUnary: GrpcUnary = {
  package: "@grpc/grpc-js",
  connect: (authority) => {
    const client = new grpc.Client(authority, grpc.credentials.createInsecure());
    return {
      call: ({ value = "x", headers = {}, signal, timeoutMs } = {}) =>
        new Promise((resolve, reject) => {
          const metadata = new grpc.Metadata();
          for (const [name, one] of Object.entries(headers)) metadata.set(name, one);
          const call = client.makeUnaryRequest(
            UNARY,
            (text: string) => Buffer.from(stringValue(text)),
            (bytes: Buffer) => fromBinary(StringValueSchema, bytes).value,
            value,
            metadata,
            timeoutMs === undefined ? {} : { deadline: Date.now() + timeoutMs },
            (error, reply) => (error === null ? resolve(reply ?? "no reply") : reject(error)),
          );
          signal?.addEventListener("abort", () => call.cancel(), { once: true });
        }),
      stream: (item, end) => {
        const call = client.makeServerStreamRequest(STREAM, (text: string) => Buffer.from(stringValue(text)), (bytes: Buffer) => fromBinary(StringValueSchema, bytes).value, "x");
        call.on("data", item);
        call.on("error", end);
        call.on("end", () => end());
        return () => call.cancel();
      },
      close: () => client.close(),
    };
  },
};

/** The unary call of the gRPC transport of `@connectrpc/connect-node`. */
export const connectNodeUnary: GrpcUnary = {
  package: "@connectrpc/connect-node",
  connect: (authority) => {
    const manager = new Http2SessionManager(`http://${authority}`);
    const client = unaryClient(createGrpcTransport({ baseUrl: `http://${authority}`, sessionManager: manager }));
    return {
      call: async ({ value = "x", ...options } = {}) => String((await client.unary({ value }, options)).value),
      stream: (item, end) => {
        const controller = new AbortController();
        const read = async (): Promise<void> => {
          for await (const { value } of client.stream({ value: "x" }, { signal: controller.signal })) item(String(value));
        };
        read().then(() => end(), end);
        return () => controller.abort();
      },
      close: () => manager.abort(),
    };
  },
};

/** The gRPC clients of the rig. */
export const grpcUnaries: readonly GrpcUnary[] = [connectNodeUnary, grpcJsUnary];

/** The adapters of the gRPC clients. */
export const lengthPrefixedAdapters: readonly EchoAdapter[] = grpcUnaries.map((one) => ({
  package: one.package,
  via: "grpc",
  carries: "text",
  matched: true,
  json: false,
  open: async ({ hold = 1 } = {}) => {
    const sent: Uint8Array[] = [];
    const peer = await startGrpcPeer(
      ({ body }) => {
        sent.push(body);
        return { body };
      },
      { hold },
    );
    const client = one.connect(peer.authority);
    return {
      echo: (value) => client.call({ value: value as string }),
      sent,
      stop: async () => {
        client.close();
        await peer.stop();
      },
    };
  },
}));
