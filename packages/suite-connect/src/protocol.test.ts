import { create } from "@bufbuild/protobuf";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { anyPack } from "@bufbuild/protobuf/wkt";
import { Code as ConnectCode, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import {
  ClientCompatRequestSchema,
  ClientCompatRequest_CancelSchema,
  ClientResponseResultSchema,
} from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import { Code } from "./gen/connectrpc/conformance/v1/config_pb.js";
import { ConformancePayload_RequestInfoSchema, HeaderSchema, UnaryRequestSchema } from "./gen/connectrpc/conformance/v1/service_pb.js";
import {
  cancelTiming,
  protoError,
  protoHeaders,
  readSizeDelimited,
  recordError,
  requestHeaders,
  singleRequestMessage,
  writeSizeDelimited,
} from "./protocol.ts";

async function* chunks(...parts: Uint8Array[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) yield part;
}

async function collect(stream: AsyncIterable<Uint8Array>): Promise<number[][]> {
  const messages: number[][] = [];
  for await (const message of stream) messages.push([...message]);
  return messages;
}

describe("the size-delimited frames", () => {
  it("put a big-endian length of 4 bytes before the message", () => {
    expect([...writeSizeDelimited(new Uint8Array([7, 8, 9]))]).toEqual([0, 0, 0, 3, 7, 8, 9]);
  });

  it("read messages that the stream cuts at each byte", async () => {
    const bytes = [...writeSizeDelimited(new Uint8Array([1, 2])), ...writeSizeDelimited(new Uint8Array(0)), ...writeSizeDelimited(new Uint8Array([3]))];
    for (let cut = 0; cut <= bytes.length; cut += 1) {
      const stream = readSizeDelimited(chunks(new Uint8Array(bytes.slice(0, cut)), new Uint8Array(bytes.slice(cut))));
      expect(await collect(stream)).toEqual([[1, 2], [], [3]]);
    }
  });

  it("read each message from a chunk with an offset in its buffer", async () => {
    const buffer = new Uint8Array([99, 0, 0, 0, 1, 5]);
    expect(await collect(readSizeDelimited(chunks(buffer.subarray(1))))).toEqual([[5]]);
  });

  it("throw when the stream ends in a message", async () => {
    await expect(collect(readSizeDelimited(chunks(new Uint8Array([0, 0, 0, 4, 1]))))).rejects.toThrow(/ended in a message/);
  });
});

describe("the cancel timing", () => {
  it("gives -1 for the counts that the request does not use", () => {
    expect(cancelTiming(create(ClientCompatRequestSchema))).toEqual({ beforeCloseSend: false, afterCloseSendMs: -1, afterNumResponses: -1 });
  });

  it("reads each case of the request", () => {
    const of = (cancel: MessageInitShape<typeof ClientCompatRequest_CancelSchema>) =>
      cancelTiming(create(ClientCompatRequestSchema, { cancel }));
    expect(of({ cancelTiming: { case: "beforeCloseSend", value: {} } }).beforeCloseSend).toBe(true);
    expect(of({ cancelTiming: { case: "afterCloseSendMs", value: 25 } }).afterCloseSendMs).toBe(25);
    expect(of({ cancelTiming: { case: "afterNumResponses", value: 0 } }).afterNumResponses).toBe(0);
  });
});

describe("the headers", () => {
  it("keep each value of a request header", () => {
    const request = create(ClientCompatRequestSchema, {
      requestHeaders: [create(HeaderSchema, { name: "x-test", value: ["a", "b"] })],
    });
    expect(requestHeaders(request).get("x-test")).toBe("a, b");
  });

  it("give one conformance header for each name", () => {
    const headers = new Headers([["x-one", "1"], ["x-two", "2"]]);
    expect(protoHeaders(headers).map((header) => [header.name, header.value])).toEqual([["x-one", ["1"]], ["x-two", ["2"]]]);
  });
});

describe("the request messages", () => {
  it("unpack the one message of the request", () => {
    const request = create(ClientCompatRequestSchema, {
      requestMessages: [anyPack(UnaryRequestSchema, create(UnaryRequestSchema, { requestData: new Uint8Array([1]) }))],
    });
    expect([...singleRequestMessage(request, UnaryRequestSchema).requestData]).toEqual([1]);
  });

  it("throw when the request has no message", () => {
    expect(() => singleRequestMessage(create(ClientCompatRequestSchema), UnaryRequestSchema)).toThrow(/0 request messages/);
  });
});

describe("the errors", () => {
  it("keep the code, the raw message and each detail", () => {
    const info = create(ConformancePayload_RequestInfoSchema, { timeoutMs: 5n });
    const error = new ConnectError("no luck", ConnectCode.ResourceExhausted, undefined, [
      { desc: ConformancePayload_RequestInfoSchema, value: info },
    ]);
    // A detail that came from the wire and that the client did not decode.
    error.details.push({ type: "example.Unknown", value: new Uint8Array([4, 2]) });
    const proto = protoError(error);
    expect(proto.code).toBe(Code.RESOURCE_EXHAUSTED);
    expect(proto.message).toBe("no luck");
    expect(proto.details.map((detail) => detail.typeUrl)).toEqual([
      "type.googleapis.com/connectrpc.conformance.v1.ConformancePayload.RequestInfo",
      "type.googleapis.com/example.Unknown",
    ]);
  });

  it("put the metadata of an error into the trailers, and into the headers when no headers came", () => {
    const result = create(ClientResponseResultSchema);
    recordError(result, new ConnectError("stop", ConnectCode.Aborted, new Headers([["x-meta", "m"]])));
    expect(result.responseHeaders.map((header) => header.name)).toEqual(["x-meta"]);
    expect(result.responseTrailers.map((header) => header.name)).toEqual(["x-meta"]);
    const withHeaders = create(ClientResponseResultSchema, { responseHeaders: [create(HeaderSchema, { name: "x-first", value: ["f"] })] });
    recordError(withHeaders, new ConnectError("stop", ConnectCode.Aborted, new Headers([["x-meta", "m"]])));
    expect(withHeaders.responseHeaders.map((header) => header.name)).toEqual(["x-first"]);
  });
});
