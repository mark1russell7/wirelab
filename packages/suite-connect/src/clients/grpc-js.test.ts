import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { create, toBinary } from "@bufbuild/protobuf";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { BinaryWriter } from "@bufbuild/protobuf/wire";
import { AnySchema, anyPack } from "@bufbuild/protobuf/wkt";
import grpc from "@grpc/grpc-js";
import { describe, expect, it } from "vitest";
import { ClientCompatRequestSchema } from "../gen/connectrpc/conformance/v1/client_compat_pb.js";
import type { ClientCompatRequest } from "../gen/connectrpc/conformance/v1/client_compat_pb.js";
import { Code, Codec, Compression, HTTPVersion, Protocol, StreamType } from "../gen/connectrpc/conformance/v1/config_pb.js";
import { HeaderSchema, ServerStreamRequestSchema, UnaryRequestSchema } from "../gen/connectrpc/conformance/v1/service_pb.js";
import { grpcJsChannel, grpcMetadata, invokeGrpcJsClient, metadataHeaders, statusDetails } from "./grpc-js.ts";

function unaryRequest(port: number, init: MessageInitShape<typeof ClientCompatRequestSchema> = {}): ClientCompatRequest {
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
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("grpcJsChannel", () => {
  it("refuses each configuration that the client does not have", () => {
    expect(() => grpcJsChannel(unaryRequest(1, { protocol: Protocol.CONNECT }))).toThrow(/protocol/);
    expect(() => grpcJsChannel(unaryRequest(1, { httpVersion: HTTPVersion.HTTP_VERSION_1 }))).toThrow(/HTTP version/);
    expect(() => grpcJsChannel(unaryRequest(1, { codec: Codec.JSON }))).toThrow(/codec/);
    expect(() => grpcJsChannel(unaryRequest(1, { compression: Compression.BR }))).toThrow(/compression/);
  });

  it("maps the compression and the receive limit to channel options", () => {
    const channel = grpcJsChannel(unaryRequest(8080, { compression: Compression.GZIP, messageReceiveLimit: 1024 }));
    expect(channel.target).toBe("127.0.0.1:8080");
    expect(channel.options).toEqual({
      "grpc.default_compression_algorithm": 2,
      "grpc.max_receive_message_length": 1024,
    });
  });
});

describe("metadata", () => {
  it("decodes a binary request header and writes it back as base64 text with no padding", () => {
    const request = unaryRequest(1, {
      requestHeaders: [
        create(HeaderSchema, { name: "x-text", value: ["a", "b"] }),
        create(HeaderSchema, { name: "x-data-bin", value: ["AQI="] }),
      ],
    });
    const metadata = grpcMetadata(request);
    expect(metadata.get("x-data-bin")).toEqual([Buffer.from([1, 2])]);
    const headers = metadataHeaders(metadata).map(({ name, value }) => [name, value]);
    expect(headers).toEqual([
      ["x-text", ["a", "b"]],
      ["x-data-bin", ["AQI"]],
    ]);
  });
});

describe("statusDetails", () => {
  it("gives the details of a google.rpc.Status and skips its other fields", () => {
    const detail = create(AnySchema, { typeUrl: "type.example/x", value: new Uint8Array([7]) });
    const bytes = new BinaryWriter()
      .uint32((1 << 3) | 0)
      .int32(5)
      .uint32((2 << 3) | 2)
      .string("not found")
      .uint32((3 << 3) | 2)
      .bytes(toBinary(AnySchema, detail))
      .finish();
    const details = statusDetails(bytes);
    expect(details.map(({ typeUrl, value }) => [typeUrl, [...value]])).toEqual([["type.example/x", [7]]]);
  });
});

describe("invokeGrpcJsClient", () => {
  it("records UNAVAILABLE for a port with no server", async () => {
    const result = await invokeGrpcJsClient(unaryRequest(await closedPort()));
    expect(result.error?.code).toBe(Code.UNAVAILABLE);
    expect(grpc.status.UNAVAILABLE).toBe(Code.UNAVAILABLE);
  });

  it("records the error of a server stream that fails before the client reads it", async () => {
    // The stream fails while the client waits for its cancel. Before the fix, the `error` event stopped the process.
    const request = unaryRequest(await closedPort(), {
      method: "ServerStream",
      streamType: StreamType.SERVER_STREAM,
      requestMessages: [anyPack(ServerStreamRequestSchema, create(ServerStreamRequestSchema))],
      cancel: { cancelTiming: { case: "afterCloseSendMs", value: 300 } },
    });
    const result = await invokeGrpcJsClient(request);
    expect(result.error?.code).toBe(Code.UNAVAILABLE);
  });

  it("refuses a method that the service does not have", async () => {
    await expect(invokeGrpcJsClient(unaryRequest(1, { method: "Missing" }))).rejects.toThrow(/no method/);
  });
});
