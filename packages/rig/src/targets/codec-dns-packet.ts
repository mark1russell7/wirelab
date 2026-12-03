/**
 * The codec target of `dns-packet` for C053: the contract of each codec of the package. Each encode gives the buffer.
 * Each decode reads from its offset, and each bytes count holds each byte that the call reads or writes.
 * A compression pointer is an offset from the start of the message (RFC 1035, section 4.1.4).
 */
import { createRequire } from "node:module";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The package and the version of the target. The version is the version that the workspace installs. */
export const DNS_PACKET = { package: "dns-packet", version: "5.6.1" } as const;

/** One question of a DNS message. */
interface Question {
  readonly type: string;
  readonly name: string;
}

/** One answer of a DNS message. */
interface Answer {
  readonly type: string;
  readonly name: string;
  readonly data: unknown;
}

/** A DNS message, with the fields that the cases read. */
interface Packet {
  readonly id?: number;
  readonly type?: string;
  readonly questions?: readonly Question[];
  readonly answers?: readonly Answer[];
}

/** A function of the package that also has the field `bytes`, the bytes of its last call. */
type Counted<F> = F & { readonly bytes: number };

/** One codec of the package: a record part or a name. */
interface Codec<T> {
  encode(value: T, buf?: Buffer, offset?: number): unknown;
  encodingLength(value: T): number;
}

/** The part of the API of `dns-packet` that the cases call. The package has no types of its own. */
interface DnsPacket {
  readonly encode: Counted<(packet: Packet, buf?: Buffer, offset?: number) => Buffer>;
  readonly decode: Counted<(buf: Buffer, offset?: number) => Packet>;
  readonly streamEncode: Counted<(packet: Packet) => Buffer>;
  readonly streamDecode: Counted<(buf: Buffer, offset?: number) => Packet | null>;
  encodingLength(packet: Packet): number;
  readonly question: Codec<Question>;
  readonly answer: Codec<Answer>;
  readonly name: Codec<string>;
}

const dns = createRequire(import.meta.url)("dns-packet") as DnsPacket;

/** The message of the offset cases. The encoder of the package writes no compression pointer. */
const PACKET: Packet = {
  type: "response",
  id: 7,
  questions: [{ type: "A", name: "a.example.com" }],
  answers: [{ type: "A", name: "a.example.com", data: "1.2.3.4" }],
};

/** The message before the second message of the cases "message after another". */
const FIRST: Packet = { type: "query", id: 1, questions: [{ type: "A", name: "first.example" }] };

/**
 * This function gives a DNS message whose answer name is a compression pointer to offset 12, the name of the question.
 * The id is 7, the question is `a.example.com` of type A, and the answer is type A with the address 1.2.3.4.
 */
export function pointerMessage(): Buffer {
  const header = "0007818000010001" + "00000000";
  const question = "0161076578616d706c6503636f6d00" + "00010001";
  const answer = "c00c" + "00010001" + "00000000" + "0004" + "01020304";
  return Buffer.from(header + question + answer, "hex");
}

/** The text of the message of `pointerMessage`, as `summary` gives it. */
const POINTER_TEXT = ["id 7", "question A a.example.com", "answer A a.example.com 1.2.3.4"];

/** This function gives the text of a decoded message: the id, each question and each answer. */
export function summary(packet: Packet | null): string[] {
  if (packet === null) return ["null"];
  return [
    `id ${String(packet.id)}`,
    ...(packet.questions ?? []).map((one) => `question ${one.type} ${one.name}`),
    ...(packet.answers ?? []).map((one) => `answer ${one.type} ${one.name} ${String(one.data)}`),
  ];
}

/** This function gives the text of a return value: a Buffer and its size, or the type of the value. */
const returned = (value: unknown): string => (Buffer.isBuffer(value) ? `a Buffer of ${String(value.length)} bytes` : `a ${typeof value}: ${JSON.stringify(value)}`);

/** This function gives the case of the return value of the call `encode`, which gets no buffer. */
function returnCase(what: string, length: number, encode: () => unknown, control?: boolean): ValueCase {
  return {
    dims: { contract: "return value", offset: "0" },
    detail: `return value | offset 0 | ${what} with no buffer`,
    ...(control === true ? { control } : {}),
    expected: [`a Buffer of ${String(length)} bytes`],
    run: () => outcomeOf(() => Promise.resolve([returned(encode())]), 5_000),
  };
}

/** One place of a message in a buffer, with its catalog word: after junk bytes, or after another message. */
interface Place {
  readonly offset: string;
  readonly what: string;
  /** This function gives the bytes before the message. With `stream`, another message is a stream message. */
  readonly before: (stream: boolean) => Buffer;
}

/** The places of a message in a buffer. */
const PLACES: readonly Place[] = [
  { offset: "1", what: "after 1 junk byte", before: () => Buffer.alloc(1) },
  { offset: "2", what: "after 2 junk bytes", before: () => Buffer.alloc(2) },
  { offset: "message after another", what: "after another message", before: (stream) => (stream ? dns.streamEncode(FIRST) : dns.encode(FIRST)) },
];

/** The decode of one case: the bytes and the offset of the message in them. */
type Decode = (buf: Buffer, offset: number) => Packet | null;

/** This function gives the case of the decode of `message` after the bytes `before`, at their end. */
function offsetCase(contract: string, offset: string, what: string, bytes: { readonly message: Buffer; readonly before: Buffer }, decode: Decode, expected: readonly string[], control?: boolean): ValueCase {
  return {
    dims: { contract, offset },
    detail: `${contract} | offset ${offset} | ${what}`,
    ...(control === true ? { control } : {}),
    expected,
    run: () => outcomeOf(() => Promise.resolve(summary(decode(Buffer.concat([bytes.before, bytes.message]), bytes.before.length))), 5_000),
  };
}

/** The decode of a message at an offset. */
const decode: Decode = (buf, offset) => dns.decode(buf, offset);

/** The decode of a stream message at an offset. */
const streamDecode: Decode = (buf, offset) => dns.streamDecode(buf, offset);

/** This function gives the cases of the contract `return value`. */
function returnCases(): ValueCase[] {
  const question: Question = { type: "A", name: "example.com" };
  const answer: Answer = { type: "A", name: "example.com", data: "1.2.3.4" };
  return [
    returnCase("encode of a message", dns.encodingLength(PACKET), () => dns.encode(PACKET), true),
    returnCase("answer.encode", dns.answer.encodingLength(answer), () => dns.answer.encode(answer), true),
    returnCase("name.encode", dns.name.encodingLength("example.com"), () => dns.name.encode("example.com")),
    returnCase("question.encode", dns.question.encodingLength(question), () => dns.question.encode(question)),
  ];
}

/**
 * This function gives the cases of the contract `offset`: `streamDecode` and `decode` of a message at each place. The
 * decode at 0 of the message alone is the reference.
 */
function offsetCases(): ValueCase[] {
  const stream = dns.streamEncode(PACKET);
  const message = dns.encode(PACKET);
  const expected = summary(dns.decode(message));
  return [
    offsetCase("offset", "0", "streamDecode of one stream message", { message: stream, before: Buffer.alloc(0) }, streamDecode, expected, true),
    ...PLACES.map((place) => offsetCase("offset", place.offset, `streamDecode ${place.what}`, { message: stream, before: place.before(true) }, streamDecode, expected)),
    ...PLACES.map((place) => offsetCase("offset", place.offset, `decode ${place.what}`, { message, before: place.before(false) }, decode, expected)),
  ];
}

/** This function gives the case of the bytes count `read`, which must be the size `size` of the message of the call. */
function countCase(what: string, size: number, read: () => number, control?: boolean): ValueCase {
  return {
    dims: { contract: "bytes count", offset: "0" },
    detail: `bytes count | offset 0 | ${what}`,
    ...(control === true ? { control } : {}),
    expected: [String(size)],
    run: () => outcomeOf(() => Promise.resolve([String(read())]), 5_000),
  };
}

/** This function gives the cases of the contract `bytes count`. */
function countCases(): ValueCase[] {
  const message = dns.encode(PACKET);
  const stream = dns.streamEncode(PACKET);
  return [
    countCase("decode.bytes of a message", message.length, () => {
      dns.decode(message);
      return dns.decode.bytes;
    }, true),
    countCase("streamEncode.bytes of a stream message", stream.length, () => {
      dns.streamEncode(PACKET);
      return dns.streamEncode.bytes;
    }),
    countCase("streamDecode.bytes of a stream message", stream.length, () => {
      dns.streamDecode(stream);
      return dns.streamDecode.bytes;
    }),
  ];
}

/** This function gives the cases of the contract `compression pointer base`: `decode` of a message with a pointer at each place. */
function pointerCases(): ValueCase[] {
  const message = pointerMessage();
  const contract = "compression pointer base";
  const what = "decode of a message with a pointer";
  return [
    offsetCase(contract, "0", what, { message, before: Buffer.alloc(0) }, decode, POINTER_TEXT, true),
    ...PLACES.map((place) => offsetCase(contract, place.offset, `${what} ${place.what}`, { message, before: place.before(false) }, decode, POINTER_TEXT)),
  ];
}

/** The codec target of `dns-packet`. */
export const dnsPacketCodecTarget: ValueTarget = {
  id: "dns-packet/codec",
  ...DNS_PACKET,
  cases: [...returnCases(), ...offsetCases(), ...countCases(), ...pointerCases()],
};
