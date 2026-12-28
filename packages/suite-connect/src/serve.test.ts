import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { anyPack } from "@bufbuild/protobuf/wkt";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { clients } from "./clients.ts";
import { connectNodeTransport } from "./clients/connect-node.ts";
import {
  ClientCompatRequestSchema,
  ClientCompatResponseSchema,
  ClientResponseResultSchema,
} from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import type { ClientCompatRequest, ClientCompatResponse } from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import { Code, HTTPVersion, Protocol, StreamType } from "./gen/connectrpc/conformance/v1/config_pb.js";
import { UnaryRequestSchema } from "./gen/connectrpc/conformance/v1/service_pb.js";
import { readSizeDelimited, writeSizeDelimited } from "./protocol.ts";
import { callLimitMs, serve } from "./serve.ts";

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

async function served(
  requests: ClientCompatRequest[],
  client = clients["connect-node"],
  limit?: (request: ClientCompatRequest) => number,
): Promise<ClientCompatResponse[]> {
  if (client === undefined) throw new Error("The test has no client.");
  const input = requests.map((request) => [...writeSizeDelimited(toBinary(ClientCompatRequestSchema, request))]).flat();
  const output: number[] = [];
  await serve(once(new Uint8Array(input)), (bytes) => output.push(...bytes), client, limit);
  const responses: ClientCompatResponse[] = [];
  for await (const bytes of readSizeDelimited(once(new Uint8Array(output)))) responses.push(fromBinary(ClientCompatResponseSchema, bytes));
  return responses;
}

/** This function gives a TCP port of the local host that nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  // test-ports: the test needs a port with no server
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function unaryRequest(port: number, protocol: Protocol): ClientCompatRequest {
  return create(ClientCompatRequestSchema, {
    testName: `unary to a closed port, protocol ${String(protocol)}`,
    httpVersion: HTTPVersion.HTTP_VERSION_2,
    protocol,
    host: "127.0.0.1",
    port,
    service: "connectrpc.conformance.v1.ConformanceService",
    method: "Unary",
    streamType: StreamType.UNARY,
    requestMessages: [anyPack(UnaryRequestSchema, create(UnaryRequestSchema))],
  });
}

describe("the client program", () => {
  it("answers each request with its test name", async () => {
    const answer = async () => create(ClientResponseResultSchema);
    const names = (await served([create(ClientCompatRequestSchema, { testName: "a" }), create(ClientCompatRequestSchema, { testName: "b" })], answer)).map(
      (response) => response.testName,
    );
    expect(names).toEqual(["a", "b"]);
  });

  it("answers a later request while an earlier call waits", async () => {
    // A call that hangs stops only its own case. Before the fix, it stopped each case after it.
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = async (request: ClientCompatRequest) => {
      if (request.testName === "held") await held;
      else release();
      return create(ClientResponseResultSchema);
    };
    const requests = [create(ClientCompatRequestSchema, { testName: "held" }), create(ClientCompatRequestSchema, { testName: "free" })];
    const names = (await served(requests, answer)).map((response) => response.testName);
    expect(names).toEqual(["free", "held"]);
  });

  it("gives an error result for a call that passes its time limit", async () => {
    // A unary call of grpc-js that gets 2 messages never ends (class C007). Before the fix, the runner recorded a setup error.
    const never = async () => new Promise<never>(() => undefined);
    const [response] = await served([create(ClientCompatRequestSchema, { testName: "hung" })], never, () => 50);
    expect(response?.result.case === "error" ? response.result.value.message : "").toMatch(/no result in 50 ms/);
  });

  it("limits each call to its deadline and a margin, and to less than the wait of the runner", () => {
    expect(callLimitMs(create(ClientCompatRequestSchema, { timeoutMs: 1000 }))).toBe(3000);
    expect(callLimitMs(create(ClientCompatRequestSchema, { timeoutMs: 60_000 }))).toBe(18_000);
    expect(callLimitMs(create(ClientCompatRequestSchema))).toBe(18_000);
  });

  it("gives an error result for a method that the client does not have", async () => {
    const [response] = await served([create(ClientCompatRequestSchema, { testName: "x", method: "Nothing", httpVersion: HTTPVersion.HTTP_VERSION_1, protocol: Protocol.CONNECT })]);
    expect(response?.result.case).toBe("error");
    expect(response?.result.case === "error" ? response.result.value.message : "").toMatch(/no method Nothing/);
  });

  it("records the error of a call to a closed port, for each protocol of connect-node", async () => {
    const port = await closedPort();
    const responses = await served([Protocol.CONNECT, Protocol.GRPC, Protocol.GRPC_WEB].map((protocol) => unaryRequest(port, protocol)));
    for (const response of responses) {
      expect(response.result.case).toBe("response");
      expect(response.result.case === "response" ? response.result.value.error?.code : undefined).toBe(Code.UNAVAILABLE);
    }
  });
});

describe("the transport of connect-node", () => {
  it("refuses HTTP/3", () => {
    expect(() => connectNodeTransport(create(ClientCompatRequestSchema, { httpVersion: HTTPVersion.HTTP_VERSION_3, protocol: Protocol.CONNECT }))).toThrow(/HTTP version 3/);
  });
});
