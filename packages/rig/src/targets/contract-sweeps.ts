/**
 * The sweep of C053 on the clients that export the codec of their wire format. It examines a message at an offset of a
 * larger buffer, a message after another, and the return value of an encoder.
 */
import { compressionBrotli, compressionGzip } from "@connectrpc/connect-node";
import { JsonHubProtocol, NullLogger } from "@microsoft/signalr";
import { createGrpcWebRequestBody, readGrpcWebResponseBody, readGrpcWebResponseTrailer } from "@protobuf-ts/grpcweb-transport";
import { RealtimeClient, type WebSocketLikeConstructor } from "@supabase/realtime-js";
import * as phoenix from "phoenix";
import { WebSocket as WsSocket } from "ws";
import { concatBytes } from "../cuts.ts";
import { supabasePhoenix } from "./adapter-json-ws.ts";
import { envelope } from "./connect-web.ts";
import { jsonText, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";

/** The offsets of the cases: values of the dimension `offset` of the class. */
const OFFSETS = [1, 2] as const;

/** This function gives `bytes` as a view of a larger buffer. The view starts at `offset`, and other bytes are around it. */
const viewAt = (bytes: Uint8Array, offset: number): Uint8Array => concatBytes([new Uint8Array(offset).fill(0xff), bytes, new Uint8Array(4).fill(0xff)]).subarray(offset, offset + bytes.length);

/** This function gives the cases of `read` on a view at each offset. The control is the view at 0. */
const offsetCases = (what: string, expected: readonly string[], read: (offset: number) => Promise<readonly string[]>): SweepCase[] => [
  { dims: { contract: "offset", offset: "0" }, detail: `control: ${what} at the offset 0`, control: true, expected, call: () => read(0) },
  ...OFFSETS.map((offset): SweepCase => ({ dims: { contract: "offset", offset: String(offset) }, detail: `${what} at the offset ${String(offset)}`, expected, call: () => read(offset) })),
];

/** The bytes of the text of the cases. */
const TEXT = Buffer.from("rig text");

/** The encoder and the decoder of the format of Phoenix: each one gives the result of its callback. */
interface PhoenixCodec {
  encode(message: object, done: (encoded: ArrayBuffer | string) => unknown): unknown;
  decode(raw: ArrayBuffer | string, done: (message: { readonly payload?: unknown }) => unknown): unknown;
}

/** This function gives the text of the payload `payload`: its bytes in hexadecimal, or its JSON. */
const payloadText = (payload: unknown): string => (payload instanceof ArrayBuffer ? Buffer.from(payload).toString("hex") : jsonText(payload));

/** This function gives the type of what the callback of `encode` gets. */
async function encodedType(codec: PhoenixCodec, payload: unknown, event = "rig"): Promise<string> {
  let given: unknown;
  await codec.encode({ join_ref: "1", ref: "2", topic: "room", event, payload }, (encoded) => (given = encoded));
  return given instanceof ArrayBuffer ? "ArrayBuffer" : typeof given;
}

/** A push of the binary format with the topic `room`, the event `rig` and the payload 1, 2. */
const PUSH = Uint8Array.from([0, 1, 4, 3, ...Buffer.from("1roomrig"), 1, 2]);

/** This function gives the payload that `decode` gives for `raw`. */
async function decodedPayload(codec: PhoenixCodec, raw: ArrayBuffer | string): Promise<string> {
  let given: unknown;
  await codec.decode(raw, (message) => (given = message.payload));
  return payloadText(given);
}

/** This function gives the cases of a codec of Phoenix. */
const phoenixCases = (codec: () => PhoenixCodec): SweepCase[] => [
  { dims: { contract: "return value" }, detail: "control: encode gives a text for a JSON payload", control: true, expected: ["string"], call: async () => [await encodedType(codec(), { a: 1 })] },
  { dims: { contract: "return value" }, detail: "encode gives an ArrayBuffer for a payload of bytes", expected: ["ArrayBuffer"], call: async () => [await encodedType(codec(), Uint8Array.of(1, 2).buffer)] },
  { dims: { contract: "return value" }, detail: "decode gives the payload of a text", expected: ['{"a":1}'], call: async () => [await decodedPayload(codec(), '["1","2","room","rig",{"a":1}]')] },
  { dims: { contract: "offset" }, detail: "decode gives the bytes after the header and the texts", expected: ["0102"], call: async () => [await decodedPayload(codec(), Uint8Array.from(PUSH).buffer)] },
];

/** The codec that `@supabase/realtime-js` gives to its socket. */
const realtimeCodec = (): PhoenixCodec => new RealtimeClient("ws://127.0.0.1:9/socket", { params: { apikey: "anon" }, transport: WsSocket as unknown as WebSocketLikeConstructor }) as unknown as PhoenixCodec;

/** This function gives the frames that the reader of gRPC-Web gives for one chunk. */
async function webFrames(chunk: Uint8Array): Promise<readonly string[]> {
  const frames: string[] = [];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(chunk);
      controller.close();
    },
  });
  await readGrpcWebResponseBody(body, "application/grpc-web+proto", (type, data) => frames.push(`${String(type)} ${Buffer.from(data).toString("latin1")}`));
  return frames;
}

/** The trailer of the gRPC-Web cases. */
const TRAILER = "grpc-status: 0\r\nx-rig: 1\r\n";

/** The frame of one message, as hexadecimal text. */
const FRAME_HEX = Buffer.from(envelope(0, TEXT).bytes).toString("hex");

/** This function gives the invocations that the hub protocol reads from `text`. */
const hubMessages = (text: string): readonly string[] => new JsonHubProtocol().parseMessages(text, NullLogger.instance).map((message) => jsonText((message as { readonly arguments?: unknown }).arguments));

/** This function gives the text of an invocation of a hub with the argument `value`. */
const invocation = (value: number): string => `${JSON.stringify({ type: 1, target: "a", arguments: [value] })}\u001e`;

/** The two compressions of `@connectrpc/connect-node`. */
const COMPRESSIONS = [compressionGzip, compressionBrotli] as const;

/** The targets of C053: a codec reads from the start of its view, reads each message, and gives the documented type. */
export const contractSweepTargets: readonly ValueTarget[] = [
  sweepTarget("@connectrpc/connect-node", "codec-contract", [
    ...COMPRESSIONS.flatMap(({ name, compress, decompress }) => [
      ...offsetCases(`${name}: compress of a view`, ["rig text"], async (offset) => [Buffer.from(await decompress(await compress(viewAt(TEXT, offset)), 1_000)).toString()]),
      ...offsetCases(`${name}: decompress of a view`, ["rig text"], async (offset) => [Buffer.from(await decompress(viewAt(await compress(TEXT), offset), 1_000)).toString()]),
      { dims: { contract: "return value" }, detail: `${name}: an empty message`, expected: ["0 bytes"], call: async () => [`${String((await decompress(await compress(new Uint8Array(0)), 1_000)).byteLength)} bytes`] },
    ]),
  ]),
  sweepTarget("@microsoft/signalr", "codec-contract", [
    { dims: { contract: "offset", offset: "0" }, detail: "control: one message", control: true, expected: ["[1]"], call: () => Promise.resolve(hubMessages(invocation(1))) },
    { dims: { contract: "offset", offset: "message after another" }, detail: "three messages in one text", expected: ["[1]", "[2]", "[3]"], call: () => Promise.resolve(hubMessages([1, 2, 3].map(invocation).join(""))) },
    {
      dims: { contract: "return value" },
      detail: "writeMessage gives one text with its separator, and parseMessages reads it",
      expected: ["[1]"],
      call: () => {
        const text = new JsonHubProtocol().writeMessage({ type: 1, target: "a", arguments: [1] } as Parameters<JsonHubProtocol["writeMessage"]>[0]);
        return Promise.resolve(hubMessages(text));
      },
    },
  ]),
  sweepTarget("@protobuf-ts/grpcweb-transport", "codec-contract", [
    ...offsetCases("createGrpcWebRequestBody of a view", [FRAME_HEX, FRAME_HEX], (offset) => {
      const view = viewAt(TEXT, offset);
      return Promise.resolve([Buffer.from(createGrpcWebRequestBody(view, "binary")).toString("hex"), Buffer.from(createGrpcWebRequestBody(view, "text"), "base64").toString("hex")]);
    }),
    ...offsetCases("readGrpcWebResponseBody of a view", ["0 rig text"], (offset) => webFrames(viewAt(envelope(0, TEXT).bytes, offset))),
    { dims: { contract: "offset", offset: "message after another" }, detail: "readGrpcWebResponseBody of two messages and a trailer in one chunk", expected: ["0 rig text", "0 b", `128 ${TRAILER}`], call: () => webFrames(concatBytes([envelope(0, TEXT).bytes, envelope(0, Buffer.from("b")).bytes, envelope(0x80, Buffer.from(TRAILER)).bytes])) },
    ...offsetCases("readGrpcWebResponseTrailer of a view", ['[0,null,{"x-rig":"1"}]'], (offset) => Promise.resolve([jsonText(readGrpcWebResponseTrailer(viewAt(Buffer.from(TRAILER), offset)))])),
  ]),
  sweepTarget("@supabase/phoenix", "codec-contract", phoenixCases(() => (supabasePhoenix as unknown as { readonly Serializer: PhoenixCodec }).Serializer)),
  // The types of the package do not have the export `Serializer`.
  sweepTarget("phoenix", "codec-contract", phoenixCases(() => (phoenix as unknown as { readonly Serializer: PhoenixCodec }).Serializer)),
  sweepTarget("@supabase/realtime-js", "codec-contract", [
    ...phoenixCases(realtimeCodec).filter(({ detail }) => !/ArrayBuffer|header/.test(detail)),
    { dims: { contract: "return value" }, detail: "encode gives an ArrayBuffer for a broadcast of bytes", expected: ["ArrayBuffer"], call: async () => [await encodedType(realtimeCodec(), { type: "broadcast", event: "rig", payload: Uint8Array.of(1, 2).buffer }, "broadcast")] },
  ]),
];
