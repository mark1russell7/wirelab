import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { create } from "@bufbuild/protobuf";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { anyPack } from "@bufbuild/protobuf/wkt";
import { describe, expect, it } from "vitest";
import { connectNodeTransport } from "./clients/connect-node.ts";
import { invokeConnectClient } from "./connect-es.ts";
import { ClientCompatRequestSchema } from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import type { ClientCompatRequest } from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import { Code, Codec, Compression, HTTPVersion, Protocol, StreamType } from "./gen/connectrpc/conformance/v1/config_pb.js";
import { BidiStreamRequestSchema, ServerStreamRequestSchema } from "./gen/connectrpc/conformance/v1/service_pb.js";

/** This function gives a port of the loopback address that no process listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  // test-ports: the test needs a port with no server
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** This function gives a request of a Connect stream call to `port`. */
function streamRequest(port: number, init: MessageInitShape<typeof ClientCompatRequestSchema>): ClientCompatRequest {
  return create(ClientCompatRequestSchema, {
    protocol: Protocol.CONNECT,
    httpVersion: HTTPVersion.HTTP_VERSION_2,
    codec: Codec.PROTO,
    compression: Compression.IDENTITY,
    host: "127.0.0.1",
    port,
    service: "connectrpc.conformance.v1.ConformanceService",
    timeoutMs: 2000,
    ...init,
  });
}

describe("invokeConnectClient", () => {
  // The promise client starts a stream call before the first read. Before the fix, a call that failed while the client
  // waited gave an unhandled rejection, and the rejection stopped the process.
  it("records the error of a server stream that fails before the client reads it", async () => {
    const request = streamRequest(await closedPort(), {
      method: "ServerStream",
      streamType: StreamType.SERVER_STREAM,
      requestMessages: [anyPack(ServerStreamRequestSchema, create(ServerStreamRequestSchema))],
      cancel: { cancelTiming: { case: "afterCloseSendMs", value: 300 } },
    });
    const result = await invokeConnectClient(connectNodeTransport(request), request);
    expect(result.error?.code).toBe(Code.UNAVAILABLE);
  });

  it("records the error of a half-duplex stream that fails while the client writes", async () => {
    const message = anyPack(BidiStreamRequestSchema, create(BidiStreamRequestSchema));
    const request = streamRequest(await closedPort(), {
      method: "BidiStream",
      streamType: StreamType.HALF_DUPLEX_BIDI_STREAM,
      requestMessages: [message, message],
      requestDelayMs: 150,
    });
    const result = await invokeConnectClient(connectNodeTransport(request), request);
    expect(result.error?.code).toBe(Code.UNAVAILABLE);
  });
});
