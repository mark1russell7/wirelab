import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { create } from "@bufbuild/protobuf";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { anyPack } from "@bufbuild/protobuf/wkt";
import { RpcError } from "@protobuf-ts/runtime-rpc";
import { describe, expect, it } from "vitest";
import { ClientCompatRequestSchema, ClientResponseResultSchema } from "../gen/connectrpc/conformance/v1/client_compat_pb.js";
import type { ClientCompatRequest } from "../gen/connectrpc/conformance/v1/client_compat_pb.js";
import { Code, Codec, Compression, HTTPVersion, Protocol, StreamType } from "../gen/connectrpc/conformance/v1/config_pb.js";
import { HeaderSchema, UnaryRequestSchema, UnaryResponseSchema } from "../gen/connectrpc/conformance/v1/service_pb.js";
import {
  conformanceServiceInfo,
  grpcWebTransport,
  invokeProtobufTsGrpcClient,
  invokeProtobufTsGrpcWebClient,
  messageType,
  recordRpcError,
  rpcCode,
  rpcMetadata,
  rpcMetadataHeaders,
} from "./protobuf-ts.ts";

function unaryRequest(
  port: number,
  init: MessageInitShape<typeof ClientCompatRequestSchema> = {},
): ClientCompatRequest {
  return create(ClientCompatRequestSchema, {
    protocol: Protocol.GRPC,
    httpVersion: HTTPVersion.HTTP_VERSION_2,
    codec: Codec.PROTO,
    compression: Compression.IDENTITY,
    host: "127.0.0.1",
    port,
    service: "connectrpc.conformance.v1.ConformanceService",
    method: "Unary",
    streamType: StreamType.UNARY,
    timeoutMs: 2000,
    requestMessages: [anyPack(UnaryRequestSchema, create(UnaryRequestSchema))],
    ...init,
  });
}

/** This function gives a port of the loopback address that no process listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  // test-ports: the test needs a port with no server
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("messageType", () => {
  it("encodes and decodes with the codec of @bufbuild/protobuf", () => {
    const type = messageType(UnaryResponseSchema);
    const message = create(UnaryResponseSchema, { payload: { data: new Uint8Array([1, 2, 3]) } });
    const decoded = type.fromBinary(type.toBinary(message));
    expect([...(decoded.payload?.data ?? [])]).toEqual([1, 2, 3]);
    expect(type.is(decoded)).toBe(true);
    expect(type.is(create(UnaryRequestSchema))).toBe(false);
    expect(() => type.toJson(message)).toThrow(/no member toJson/);
  });

  it("gives each method of the service with its stream kind", () => {
    const kinds = conformanceServiceInfo.methods.map((m) => [m.name, m.clientStreaming, m.serverStreaming]);
    expect(kinds).toContainEqual(["Unary", false, false]);
    expect(kinds).toContainEqual(["ServerStream", false, true]);
    expect(kinds).toContainEqual(["ClientStream", true, false]);
    expect(kinds).toContainEqual(["BidiStream", true, true]);
    const idempotent = conformanceServiceInfo.methods.find((m) => m.name === "IdempotentUnary");
    expect(idempotent?.idempotency).toBe("NO_SIDE_EFFECTS");
  });
});

describe("metadata", () => {
  it("keeps each value of a request header and writes a binary value back with no padding", () => {
    const request = unaryRequest(1, {
      requestHeaders: [create(HeaderSchema, { name: "x-text", value: ["a", "b"] })],
    });
    expect(rpcMetadata(request)).toEqual({ "x-text": ["a", "b"] });
    const headers = rpcMetadataHeaders({ "x-data-bin": "AQI=", "x-text": "a" }).map(({ name, value }) => [name, value]);
    expect(headers).toEqual([
      ["x-data-bin", ["AQI"]],
      ["x-text", ["a"]],
    ]);
  });
});

describe("rpcCode", () => {
  it("maps the code names of protobuf-ts to the conformance codes", () => {
    expect(rpcCode("UNAVAILABLE")).toBe(Code.UNAVAILABLE);
    expect(rpcCode("CANCELLED")).toBe(Code.CANCELED);
    expect(rpcCode("NOT_A_CODE")).toBe(Code.UNKNOWN);
  });

  it("records the code, the message and the trailers of an error", () => {
    const result = create(ClientResponseResultSchema);
    recordRpcError(result, new RpcError("gone", "NOT_FOUND", { "x-trailer": "t" }));
    expect(result.error?.code).toBe(Code.NOT_FOUND);
    expect(result.error?.message).toBe("gone");
    expect(result.responseTrailers.map(({ name }) => name)).toEqual(["x-trailer"]);
    expect(() => recordRpcError(result, new Error("bug"))).toThrow("bug");
  });
});

describe("grpcWebTransport", () => {
  it("refuses each configuration that the transport does not have", () => {
    const web = { protocol: Protocol.GRPC_WEB, httpVersion: HTTPVersion.HTTP_VERSION_1 };
    expect(() => grpcWebTransport(unaryRequest(1))).toThrow(/protocol/);
    expect(() => grpcWebTransport(unaryRequest(1, { ...web, httpVersion: HTTPVersion.HTTP_VERSION_2 }))).toThrow(/HTTP/);
    expect(() => grpcWebTransport(unaryRequest(1, { ...web, compression: Compression.GZIP }))).toThrow(/compression/);
    expect(() => grpcWebTransport(unaryRequest(1, { ...web, serverTlsCert: new Uint8Array([1]) }))).toThrow(/TLS/);
  });
});

describe("calls to a port with no server", () => {
  it("record UNAVAILABLE for the gRPC transport", async () => {
    const result = await invokeProtobufTsGrpcClient(unaryRequest(await closedPort()));
    expect(result.error?.code).toBe(Code.UNAVAILABLE);
  });

  it("record an error for the gRPC-Web transport", async () => {
    const port = await closedPort();
    const result = await invokeProtobufTsGrpcWebClient(
      unaryRequest(port, { protocol: Protocol.GRPC_WEB, httpVersion: HTTPVersion.HTTP_VERSION_1 }),
    );
    // The transport gives INTERNAL for a refused connection, where the gRPC transport gives UNAVAILABLE. The conformance
    // run of W31 examines this difference, thus the test does not pin the code.
    expect(result.error).toBeDefined();
  });
});
