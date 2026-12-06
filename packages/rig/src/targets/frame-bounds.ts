/**
 * The targets of C018: a decoder that advances by the bytes that it parsed, not by the declared length. Each case gives
 * one stream of frames to a reader of the package. A reference reader frames the same bytes by the declared length of
 * each frame. The lines of the package reader must equal the lines of the reference reader.
 */
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tableFromArrays, tableFromIPC, tableToIPC, type Table } from "apache-arrow";
import { Message } from "apache-arrow/ipc/metadata/message";
import { createPublicClient } from "viem";
import { createPublicClient as fixedCreatePublicClient } from "viem-2.58.1";
import { ipc } from "viem/node";
import { ipc as fixedIpc } from "viem-2.58.1/node";
import { outcomeOf } from "../outcome.ts";
import { APACHE_ARROW } from "./apache-arrow.ts";
import { concat, frameOf } from "./apache-arrow-ipc.ts";
import { DNS_PACKET, summary } from "./codec-dns-packet.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The continuation marker before the metadata length of each Arrow IPC message. */
const CONTINUATION = 0xffff_ffff;

/** The header types of Arrow IPC messages that the cases use. A stream reader reads only the first three. */
export const HEADER = { schema: 1, dictionaryBatch: 2, recordBatch: 3, tensor: 4, sparseTensor: 5 } as const;

/** The header types that a reader of a record batch stream reads. The reference reader skips each other message by its body length. */
const READ_TYPES: ReadonlySet<number> = new Set([HEADER.schema, HEADER.dictionaryBatch, HEADER.recordBatch]);

/** The bounds of one frame of an Arrow IPC stream, and the fields of its metadata that framing needs. */
interface ArrowFrame {
  readonly start: number;
  readonly end: number;
  readonly headerType: number;
}

/**
 * This function gives the byte position of the field `field` of the root table of a FlatBuffers buffer. When the
 * table has no value for the field, it gives undefined. The root offset is at byte 0, and the vtable offset is at the
 * table.
 */
function fieldPosition(metadata: DataView, field: number): number | undefined {
  const table = metadata.getUint32(0, true);
  const vtable = table - metadata.getInt32(table, true);
  const slot = 4 + 2 * field;
  if (slot >= metadata.getUint16(vtable, true)) return undefined;
  const offset = metadata.getUint16(vtable + slot, true);
  return offset === 0 ? undefined : table + offset;
}

/** The fields of the table `Message` of the Arrow format that the cases read or change. */
const FIELD = { headerType: 1, bodyLength: 3 } as const;

/** This function gives a view of the metadata of the frame that starts at `start` in `stream`. */
function metadataOf(stream: Uint8Array, start: number): DataView {
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const length = view.getInt32(start + 4, true);
  return new DataView(stream.buffer, stream.byteOffset + start + 8, length);
}

/**
 * This function gives the frames of an Arrow IPC stream by the declared lengths: the metadata length of the prefix and
 * the field `bodyLength`. It stops at the end-of-stream marker. It reads no header, so it frames each header type.
 */
export function framesOf(stream: Uint8Array): ArrowFrame[] {
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const frames: ArrowFrame[] = [];
  let at = 0;
  while (at + 8 <= stream.length) {
    if (view.getUint32(at, true) !== CONTINUATION) throw new Error(`The stream has no continuation marker at byte ${String(at)}.`);
    const length = view.getInt32(at + 4, true);
    if (length === 0) break;
    const metadata = metadataOf(stream, at);
    const typeAt = fieldPosition(metadata, FIELD.headerType);
    const bodyAt = fieldPosition(metadata, FIELD.bodyLength);
    const headerType = typeAt === undefined ? 0 : metadata.getUint8(typeAt);
    const bodyLength = bodyAt === undefined ? 0 : Number(metadata.getBigInt64(bodyAt, true));
    const end = at + 8 + length + bodyLength;
    frames.push({ start: at, end, headerType });
    at = end;
  }
  return frames;
}

/** The end-of-stream marker: the continuation marker and the metadata length 0. */
const endOfStream = (): Uint8Array => {
  const end = new Uint8Array(8);
  new DataView(end.buffer).setUint32(0, CONTINUATION, true);
  return end;
};

/** This function gives the lines of a table: the count of rows and the values of the column `x`. */
function tableLines(table: Table): string[] {
  return [`rows ${String(table.numRows)}`, `x ${JSON.stringify([...(table.getChild("x") ?? [])])}`];
}

/**
 * The reference reader of Arrow IPC streams. It frames the stream by the declared lengths, and drops each message that
 * a record batch stream does not read, with its body. Then `tableFromIPC` reads the frames that stay.
 */
export function referenceArrowLines(stream: Uint8Array): string[] {
  const kept = framesOf(stream).filter((frame) => READ_TYPES.has(frame.headerType));
  return tableLines(tableFromIPC(concat([...kept.map((frame) => stream.subarray(frame.start, frame.end)), endOfStream()])));
}

/** This function gives the frames of the stream of a table with one `Int32` column `x`. */
function tableFrames(values: readonly number[]): { readonly stream: Uint8Array; readonly frames: ArrowFrame[] } {
  const stream = tableToIPC(tableFromArrays({ x: Int32Array.from(values) }), "stream");
  return { stream, frames: framesOf(stream) };
}

/** This function gives the bytes of the one frame of the header type `headerType` of a stream. */
function frameBytes(of: { readonly stream: Uint8Array; readonly frames: ArrowFrame[] }, headerType: number): Uint8Array {
  const found = of.frames.filter((frame) => frame.headerType === headerType);
  if (found.length !== 1) throw new Error(`The stream of the rig has ${String(found.length)} frames of the header type ${String(headerType)}.`);
  const frame = found[0] as ArrowFrame;
  return of.stream.slice(frame.start, frame.end);
}

/**
 * This function gives a frame of the header type `headerType` with the body `body`. It copies the prefix and the
 * metadata of the record batch frame `batch`, and changes the fields `headerType` and `bodyLength` in place. The
 * metadata keeps the header of the record batch. A reader that does not read the header type skips the message.
 */
export function skippedFrame(batch: Uint8Array, headerType: number, body: Uint8Array): Uint8Array {
  const length = new DataView(batch.buffer, batch.byteOffset, batch.byteLength).getInt32(4, true);
  const head = batch.slice(0, 8 + length);
  const metadata = metadataOf(head, 0);
  const typeAt = fieldPosition(metadata, FIELD.headerType);
  const bodyAt = fieldPosition(metadata, FIELD.bodyLength);
  if (typeAt === undefined || bodyAt === undefined) throw new Error("The record batch frame of the rig has no header type or no body length.");
  metadata.setUint8(typeAt, headerType);
  metadata.setBigInt64(bodyAt, BigInt(body.length), true);
  return concat([head, body]);
}

/** The values of the column `x` of the visible stream, and of the record batch in the body of a skipped message. */
const VISIBLE = [1, 2, 3] as const;
const HIDDEN = [666, 777, 888] as const;

/** One case of the Arrow target: its dimensions, its text and its stream. */
interface ArrowCase {
  readonly dims: Readonly<Record<string, string>>;
  readonly what: string;
  readonly control?: boolean;
  readonly stream: Uint8Array;
}

/** This function gives the streams of the cases of the Arrow target. */
function arrowCases(): ArrowCase[] {
  const visible = tableFrames(VISIBLE);
  const hidden = tableFrames(HIDDEN);
  const schema = frameBytes(visible, HEADER.schema);
  const batch = frameBytes(visible, HEADER.recordBatch);
  const hiddenBatch = frameBytes(hidden, HEADER.recordBatch);
  const field = "declared length of a body";
  const skipped = "message that the reader skips";
  // A body may end with bytes after its last buffer. The reader moves by the body length, so the bytes stay unread.
  const metadata = metadataOf(batch, 0);
  const message = Message.decode(batch.subarray(8, 8 + metadata.byteLength));
  const batchBody = batch.subarray(batch.length - message.bodyLength);
  const paddedBody = concat([batchBody, new Uint8Array(8).fill(0xff)]);
  const paddedBatch = frameOf(Message.from(message.header(), paddedBody.length), paddedBody);
  return [
    { dims: { field }, what: "a Schema and a RecordBatch", control: true, stream: concat([schema, batch, endOfStream()]) },
    {
      dims: { field, badValue: "longer than the data" },
      what: "a RecordBatch with 8 bytes after its last buffer",
      control: true,
      stream: concat([schema, paddedBatch, endOfStream()]),
    },
    {
      dims: { field, content: skipped },
      what: "a Tensor message whose body is a RecordBatch message, before the RecordBatch",
      stream: concat([schema, skippedFrame(batch, HEADER.tensor, hiddenBatch), batch, endOfStream()]),
    },
    {
      dims: { field, content: skipped },
      what: "a SparseTensor message whose body is a RecordBatch message, before the RecordBatch",
      stream: concat([schema, skippedFrame(batch, HEADER.sparseTensor, hiddenBatch), batch, endOfStream()]),
    },
    {
      dims: { field, content: skipped },
      what: "a Tensor message whose body is 16 zero bytes, before the RecordBatch",
      stream: concat([schema, skippedFrame(batch, HEADER.tensor, new Uint8Array(16)), batch, endOfStream()]),
    },
  ];
}

/** This function makes the value case of the stream `one`: `tableFromIPC` against the reference reader. */
function arrowValueCase(one: ArrowCase): ValueCase {
  const cell = Object.values(one.dims).join(" | ");
  return {
    dims: one.dims,
    detail: `${cell} | tableFromIPC of ${one.what}`,
    ...(one.control === true ? { control: true } : {}),
    expected: referenceArrowLines(one.stream),
    run: () => outcomeOf(() => Promise.resolve(tableLines(tableFromIPC(one.stream))), LIMIT_MS),
  };
}

/**
 * The target `apache-arrow/stream-frames`. The stream reader of `apache-arrow` 21.2.0 reads only the header types
 * Schema, RecordBatch and DictionaryBatch. It drops the metadata of a message of another type, but not its body. So it
 * reads the body as the next messages (F0197).
 */
export const arrowFrameTarget: ValueTarget = { id: "apache-arrow/stream-frames", ...APACHE_ARROW, cases: arrowCases().map(arrowValueCase) };

/** A DNS message, with the fields that the cases write. */
interface Packet {
  readonly type: string;
  readonly id: number;
  readonly questions: readonly { readonly type: string; readonly name: string }[];
}

/** A function of `dns-packet` that also has the field `bytes`, the bytes of its last call. */
type Counted<F> = F & { readonly bytes: number };

/** The part of the API of `dns-packet` that the cases call. The package has no types of its own. */
interface DnsPacket {
  readonly decode: (buf: Buffer) => Packet;
  readonly streamEncode: (packet: Packet) => Buffer;
  readonly streamDecode: Counted<(buf: Buffer) => Packet | null>;
}

const dns = createRequire(import.meta.url)("dns-packet") as DnsPacket;

/** The messages of a TCP stream of the cases (RFC 1035, section 4.2.2: a 2-byte length before each message). */
const MESSAGES: readonly Packet[] = [
  { type: "query", id: 1, questions: [{ type: "A", name: "first.example" }] },
  { type: "query", id: 2, questions: [{ type: "A", name: "second.example" }] },
  { type: "query", id: 3, questions: [{ type: "AAAA", name: "third.example" }] },
];

/** The line of the end of a stream: the reader read each byte. */
const END = "end of the stream";

/** The most frames that a reader reads from one stream. A stream of the cases has at most 3. */
const MAX_FRAMES = 8;

/**
 * The reference reader of a TCP stream of DNS messages. It reads the declared length of each frame, and decodes only
 * the bytes of that frame. Then it moves to the next frame by the declared length.
 */
export function referenceDnsLines(stream: Buffer): string[] {
  const lines: string[] = [];
  let at = 0;
  while (at < stream.length && lines.length < MAX_FRAMES) {
    if (stream.length - at < 2) return [...lines, `wait for ${String(2 - (stream.length - at))} more bytes`];
    const length = stream.readUInt16BE(at);
    if (stream.length - at - 2 < length) return [...lines, `wait for ${String(length + 2 - (stream.length - at))} more bytes`];
    lines.push(...summary(dns.decode(stream.subarray(at + 2, at + 2 + length))));
    at += 2 + length;
  }
  return [...lines, END];
}

/**
 * This function reads a TCP stream with `streamDecode`. After each message, it removes the bytes of `step` from the
 * start of the buffer. A null from `streamDecode` tells that the buffer has less than one frame.
 */
function streamDecodeLines(stream: Buffer, step: (buffer: Buffer) => number): string[] {
  const lines: string[] = [];
  let buffer = stream;
  while (buffer.length > 0 && lines.length < MAX_FRAMES) {
    if (buffer.length < 2) return [...lines, `wait for ${String(2 - buffer.length)} more bytes`];
    const packet = dns.streamDecode(buffer);
    if (packet === null) return [...lines, `wait for ${String(buffer.readUInt16BE(0) + 2 - buffer.length)} more bytes`];
    lines.push(...summary(packet));
    buffer = buffer.subarray(step(buffer));
  }
  return [...lines, END];
}

/** The step of a reader that moves by the declared length of the frame. */
const byDeclaredLength = (buffer: Buffer): number => 2 + buffer.readUInt16BE(0);

/** The step of a reader that moves by `streamDecode.bytes`, the bytes that the package tells it read. */
const byStreamDecodeBytes = (): number => dns.streamDecode.bytes;

/** This function makes one case of the DNS target: `count` messages in one stream, and the step of the reader. */
function dnsCase(count: number, step: "declared" | "bytes"): ValueCase {
  const stream = Buffer.concat(MESSAGES.slice(0, count).map((one) => dns.streamEncode(one)));
  const how = step === "declared" ? "the declared length" : "streamDecode.bytes";
  return {
    dims: { field: "declared length of a frame" },
    detail: `declared length of a frame | ${String(count)} stream messages, the reader moves by ${how}`,
    ...(step === "declared" ? { control: true } : {}),
    expected: referenceDnsLines(stream),
    run: () => outcomeOf(() => Promise.resolve(streamDecodeLines(stream, step === "declared" ? byDeclaredLength : byStreamDecodeBytes)), LIMIT_MS),
  };
}

/**
 * The target `dns-packet/stream-frames`. The field `streamDecode.bytes` of `dns-packet` 5.6.1 is `decode.bytes`. It does
 * not count the 2-byte length of the frame. So a reader that moves by it starts the next frame 2 bytes early (F0216).
 */
export const dnsFrameTarget: ValueTarget = {
  id: "dns-packet/stream-frames",
  ...DNS_PACKET,
  cases: [dnsCase(2, "declared"), dnsCase(3, "declared"), dnsCase(2, "bytes"), dnsCase(3, "bytes")],
};

/** The release of `viem` of a case: `base` is 2.58.0, `fixed` is 2.58.1. */
export type ViemRelease = "base" | "fixed";

/** The text of the result of each request of an IPC case. The method `eth_chainId` gives the chain id 1. */
const RESOLVED = "resolved 1";

/** The count of requests of an IPC case. Each request waits for its reply up to 1 s. */
const REQUESTS = 3;

/** The time in milliseconds between the two parts of a reply that the IPC peer splits. */
const SPLIT_GAP_MS = 50;

/**
 * This function starts an IPC peer that answers each JSON-RPC request. Before its first reply, it writes the bytes
 * `before`. Then it sends `REQUESTS` requests with `eth_chainId` over the IPC transport of `release`, one at a time, and
 * gives the result of each request. When `split` has a value, the peer writes its first reply in two parts. The second
 * part starts at the character `split` of the reply, after `SPLIT_GAP_MS`.
 */
export async function ipcLines(release: ViemRelease, before: string, split?: number): Promise<string[]> {
  const name = `wirelab-ipc-${String(process.pid)}-${String(Math.random()).slice(2, 10)}`;
  const path = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
  let replies = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    let text = "";
    socket.on("data", (data: Buffer) => {
      // The client sends its requests as JSON objects with no separator between them.
      text += data.toString();
      const parts = text.split(/(?<=\})(?=\{)/);
      text = "";
      for (const part of parts) {
        const request = JSON.parse(part) as { readonly id: number };
        const first = replies === 0;
        replies += 1;
        const reply = `${first ? before : ""}{"jsonrpc":"2.0","id":${String(request.id)},"result":"0x1"}\n`;
        if (!first || split === undefined) socket.write(reply);
        else {
          const at = before.length + split;
          socket.write(reply.slice(0, at));
          setTimeout(() => {
            if (!socket.destroyed) socket.write(reply.slice(at));
          }, SPLIT_GAP_MS);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, () => resolve()));
  try {
    const options = { retryCount: 0, timeout: 1_000, reconnect: false } as const;
    const client = release === "base" ? createPublicClient({ transport: ipc(path, options) }) : fixedCreatePublicClient({ transport: fixedIpc(path, options) });
    const lines: string[] = [];
    for (let index = 0; index < REQUESTS; index += 1) {
      lines.push(
        await client.getChainId().then(
          (id) => `resolved ${String(id)}`,
          (error: unknown) => `rejected ${error instanceof Error ? error.name : String(error)}`,
        ),
      );
    }
    return lines;
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** The lines of the reference reader of an IPC case: the reader frames each JSON object, so each request gets its reply. */
export const IPC_REFERENCE: readonly string[] = Array.from({ length: REQUESTS }, () => RESOLVED);

/** The bytes that the peer writes before its first reply in each IPC case. */
export const IPC_BEFORE = { none: "", "stray closing brace": "}\n" } as const;

/** This function makes one case of the IPC target of `viem`. */
function ipcCase(before: keyof typeof IPC_BEFORE): ValueCase {
  const control = before === "none";
  return {
    dims: { field: "separator of a batch" },
    detail: `separator of a batch | ${control ? "the peer writes only replies" : `the peer writes a ${before} before its first reply`}`,
    ...(control ? { control } : {}),
    expected: IPC_REFERENCE,
    run: () => outcomeOf(() => ipcLines("base", IPC_BEFORE[before]), LIMIT_MS),
  };
}

/**
 * The target `viem/ipc-frames`. The IPC transport of `viem` 2.58.0 splits the stream of replies where the count of
 * braces is 0. A stray closing brace sets the count to -1 for the life of the socket. Then the transport finds no
 * later reply, and each request times out (F0152). The release 2.58.1 has the fix of `viem` #5573.
 */
export const viemFrameTarget: ValueTarget = { id: "viem/ipc-frames", package: "viem", version: "2.58.0", cases: [ipcCase("none"), ipcCase("stray closing brace")] };

/** Each target of C018. */
export const frameBoundTargets: readonly ValueTarget[] = [arrowFrameTarget, dnsFrameTarget, viemFrameTarget];
