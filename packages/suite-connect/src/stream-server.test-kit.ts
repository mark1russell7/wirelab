/**
 * The servers of the generated tests: one for HTTP/1.1 and one for HTTP/2. Each server gives the bytes of a test as the
 * body of a server stream. Thus each test controls each byte that a client gets.
 */
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttp2Server, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo, Server, Socket } from "node:net";
import { create, toBinary } from "@bufbuild/protobuf";
import { anyPack } from "@bufbuild/protobuf/wkt";
import { writePieces } from "@wirelab/suite-engineio/generated";
import { clients } from "./clients.ts";
import { ClientCompatRequestSchema } from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import { Codec, Compression, HTTPVersion, Protocol, StreamType } from "./gen/connectrpc/conformance/v1/config_pb.js";
import { ServerStreamRequestSchema, ServerStreamResponseSchema } from "./gen/connectrpc/conformance/v1/service_pb.js";
import { writeSizeDelimited } from "./protocol.ts";

/** The body of the next reply, in pieces. The tests run one call at a time. */
let reply: readonly Uint8Array[] = [];

/** This function gives one envelope: a byte of flags, a length of 4 bytes, big-endian, and the message. */
export function envelope(flags: number, message: Uint8Array): Uint8Array {
  return Uint8Array.from([flags, ...writeSizeDelimited(message)]);
}

const utf8 = new TextEncoder();

/** The envelope that ends a stream with no error, for each protocol that puts it in the body. */
const ends = {
  connect: envelope(0b10, utf8.encode("{}")),
  grpcWeb: envelope(0x80, utf8.encode("grpc-status: 0\r\n")),
  grpc: new Uint8Array(0),
};

const http1 = createHttpServer((request, response) => {
  request.resume();
  request.on("end", () => {
    response.writeHead(200, { "content-type": request.headers["content-type"] });
    void writePieces(reply, (piece) => response.write(piece)).then(() => response.end());
  });
});

const http2 = createHttp2Server();
http2.on("stream", (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
  stream.on("error", () => undefined);
  stream.resume();
  stream.on("end", () => {
    stream.respond({ ":status": 200, "content-type": headers["content-type"] }, { waitForTrailers: true });
    stream.on("wantTrailers", () => stream.sendTrailers({ "grpc-status": "0" }));
    void writePieces(reply, (piece) => stream.write(piece)).then(() => stream.end());
  });
});

const servers: readonly Server[] = [http1, http2];
const sockets = new Set<Socket>();
const portOf = (server: Server): number => (server.address() as AddressInfo).port;

/** This function starts the servers of the routes. */
export async function startStreamServers(): Promise<void> {
  for (const server of servers) {
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.once("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  }
}

/** This function stops the servers and their connections. */
export async function stopStreamServers(): Promise<void> {
  const closed = servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve())));
  for (const socket of sockets) socket.destroy();
  await Promise.all(closed);
}

/** One client with one protocol. */
export interface Route {
  readonly client: string;
  readonly protocol: Protocol;
  readonly server: Server;
  readonly httpVersion: HTTPVersion;
  readonly end: Uint8Array;
}

const web = { server: http1, httpVersion: HTTPVersion.HTTP_VERSION_1 };
const h2 = { protocol: Protocol.GRPC, server: http2, httpVersion: HTTPVersion.HTTP_VERSION_2, end: ends.grpc };
/** The routes of the tests: each client with each protocol that it has. */
export const routes: readonly (readonly [string, Route])[] = [
  ["connect-node, Connect", { client: "connect-node", protocol: Protocol.CONNECT, ...web, end: ends.connect }],
  ["connect-node, gRPC-Web", { client: "connect-node", protocol: Protocol.GRPC_WEB, ...web, end: ends.grpcWeb }],
  ["protobuf-ts-grpcweb, gRPC-Web", { client: "protobuf-ts-grpcweb", protocol: Protocol.GRPC_WEB, ...web, end: ends.grpcWeb }],
  ["connect-node, gRPC", { client: "connect-node", ...h2 }],
  ["grpc-js, gRPC", { client: "grpc-js", ...h2 }],
  ["protobuf-ts-grpc, gRPC", { client: "protobuf-ts-grpc", ...h2 }],
];

/** This function gives the envelope of one message of the server stream. */
export function messageEnvelope(bytes: Uint8Array, flags = 0): Uint8Array {
  return envelope(flags, toBinary(ServerStreamResponseSchema, create(ServerStreamResponseSchema, { payload: { data: bytes } })));
}

/**
 * This function makes the server stream of a route. The pieces are the body of the reply. It gives the bytes of each
 * message and the code of the error. The value of `data` is `undefined` for a call that failed with an error with no code.
 */
export async function streamOf(route: Route, pieces: readonly Uint8Array[]): Promise<{ readonly data: number[][] | undefined; readonly error: number | "no code" | undefined }> {
  reply = pieces;
  const client = clients[route.client];
  if (client === undefined) throw new Error(`The suite has no client ${route.client}.`);
  const call = client(
    create(ClientCompatRequestSchema, {
      protocol: route.protocol,
      httpVersion: route.httpVersion,
      codec: Codec.PROTO,
      compression: Compression.IDENTITY,
      host: "127.0.0.1",
      port: portOf(route.server),
      service: "connectrpc.conformance.v1.ConformanceService",
      method: "ServerStream",
      streamType: StreamType.SERVER_STREAM,
      timeoutMs: 3000,
      requestMessages: [anyPack(ServerStreamRequestSchema, create(ServerStreamRequestSchema))],
    }),
  );
  let result: Awaited<typeof call>;
  try {
    result = await call;
  } catch (thrown) {
    // client bug: F0247. grpc-js gives an error with no code, and the client of the suite throws it with no result.
    if (thrown instanceof Error && "code" in thrown && thrown.code === undefined) return { data: undefined, error: "no code" };
    throw thrown;
  }
  return { data: result.payloads.map((payload) => [...payload.data]), error: result.error?.code };
}
