// The generated frames of W12 for Connect, gRPC-Web and gRPC. A server of this file writes the envelopes of a server
// stream, and cuts the bytes at generated places. Each client gives each message one time, in order and with no change.
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttp2Server, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo, Server, Socket } from "node:net";
import { create, toBinary } from "@bufbuild/protobuf";
import { anyPack } from "@bufbuild/protobuf/wkt";
import { cutBytes, generatedRuns, wireBytes, wireCuts, writePieces } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clients } from "./clients.ts";
import { ClientCompatRequestSchema } from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import { Codec, Compression, HTTPVersion, Protocol, StreamType } from "./gen/connectrpc/conformance/v1/config_pb.js";
import { ServerStreamRequestSchema, ServerStreamResponseSchema } from "./gen/connectrpc/conformance/v1/service_pb.js";
import { readSizeDelimited, writeSizeDelimited } from "./protocol.ts";

/** The body of the next reply, in pieces. The tests run one call at a time. */
let reply: readonly Uint8Array[] = [];

/** This function gives one envelope: a byte of flags, a length of 4 bytes, big-endian, and the message. */
function envelope(flags: number, message: Uint8Array): Uint8Array {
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

beforeAll(async () => {
  for (const server of servers) {
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.once("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  }
});

afterAll(async () => {
  const closed = servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve())));
  for (const socket of sockets) socket.destroy();
  await Promise.all(closed);
});

/** One client with one protocol. */
interface Route {
  readonly client: string;
  readonly protocol: Protocol;
  readonly server: Server;
  readonly httpVersion: HTTPVersion;
  readonly end: Uint8Array;
}

const web = { server: http1, httpVersion: HTTPVersion.HTTP_VERSION_1 };
const h2 = { protocol: Protocol.GRPC, server: http2, httpVersion: HTTPVersion.HTTP_VERSION_2, end: ends.grpc };
const routes: readonly (readonly [string, Route])[] = [
  ["connect-node, Connect", { client: "connect-node", protocol: Protocol.CONNECT, ...web, end: ends.connect }],
  ["connect-node, gRPC-Web", { client: "connect-node", protocol: Protocol.GRPC_WEB, ...web, end: ends.grpcWeb }],
  ["protobuf-ts-grpcweb, gRPC-Web", { client: "protobuf-ts-grpcweb", protocol: Protocol.GRPC_WEB, ...web, end: ends.grpcWeb }],
  ["connect-node, gRPC", { client: "connect-node", ...h2 }],
  ["grpc-js, gRPC", { client: "grpc-js", ...h2 }],
  ["protobuf-ts-grpc, gRPC", { client: "protobuf-ts-grpc", ...h2 }],
];

/** This function makes the server stream of a route, and gives the bytes of each message and the code of the error. */
async function streamOf(route: Route): Promise<{ readonly data: number[][]; readonly error: number | undefined }> {
  const client = clients[route.client];
  if (client === undefined) throw new Error(`The suite has no client ${route.client}.`);
  const result = await client(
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
  return { data: result.payloads.map((payload) => [...payload.data]), error: result.error?.code };
}

const messages = fc.array(wireBytes, { maxLength: 6 });

describe("the generated envelopes of a server stream", () => {
  it.each(routes)("%s: each message arrives one time and in order, for each cut of the bytes", async (name, route) => {
    await fc.assert(
      fc.asyncProperty(messages, wireCuts, async (data, cuts) => {
        const envelopes = data.map((bytes) => envelope(0, toBinary(ServerStreamResponseSchema, create(ServerStreamResponseSchema, { payload: { data: bytes } }))));
        reply = cutBytes(Uint8Array.from([...envelopes, route.end].flatMap((item) => [...item])), cuts);
        expect(await streamOf(route)).toEqual({ data: data.map((bytes) => [...bytes]), error: undefined });
      }),
      generatedRuns(`suite-connect/${name}`),
    );
  });
});

async function* streamed(pieces: readonly Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* pieces;
}

async function collect(pieces: readonly Uint8Array[]): Promise<number[][]> {
  const found: number[][] = [];
  for await (const message of readSizeDelimited(streamed(pieces))) found.push([...message]);
  return found;
}

describe("the generated size-delimited frames of the runner", () => {
  it("come back with no change, for each cut of the bytes", async () => {
    await fc.assert(
      fc.asyncProperty(messages, wireCuts, async (data, cuts) => {
        const bytes = Uint8Array.from(data.flatMap((message) => [...writeSizeDelimited(message)]));
        expect(await collect(cutBytes(bytes, cuts))).toEqual(data.map((message) => [...message]));
      }),
      generatedRuns("suite-connect/size-delimited", 200),
    );
  });

  it("give an error when the stream ends in a message", async () => {
    await fc.assert(
      fc.asyncProperty(wireBytes, fc.nat(), wireCuts, async (message, end, cuts) => {
        const framed = writeSizeDelimited(message);
        const short = framed.slice(0, 1 + (end % (framed.byteLength - 1)));
        await expect(collect(cutBytes(short, cuts))).rejects.toThrow("The stream ended in a message");
      }),
      generatedRuns("suite-connect/size-delimited-short", 200),
    );
  });
});
