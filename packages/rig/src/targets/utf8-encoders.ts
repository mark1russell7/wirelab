/**
 * The string targets of C035: the UTF-8 encoders of `protobufjs`, `@msgpack/msgpack`, `msgpackr`, `bson`,
 * `@bufbuild/protobuf` and `viem`. Each encoder has a fast path for short strings and another path for long strings.
 * Each case puts a lone surrogate at the end of an ASCII string, at a length near the threshold of the two paths. The
 * payload bytes of the encoder are equal to the bytes of `TextEncoder`, at each length.
 */
import { BinaryReader, BinaryWriter } from "@bufbuild/protobuf/wire";
import { encode } from "@msgpack/msgpack";
import { sha256Hex } from "@mark1russell7/rigor-generators";
import { serialize } from "bson";
import { Packr } from "msgpackr";
import protobuf from "protobufjs";
import { stringToBytes } from "viem";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The bad ends of a string: the catalog word and the code units. */
const INPUTS = [
  { word: "lone high surrogate", units: "\uD800" },
  { word: "lone low surrogate", units: "\uDC00" },
  { word: "reversed pair", units: "\uDC00\uD800" },
] as const;

/** The end of a control string: a valid surrogate pair. A control of length 1 uses a two-byte character. */
const PAIR = "😀";

/** This function gives the catalog words of the lengths, with the length in code units for the threshold `threshold`. */
const lengthsOf = (threshold: number): readonly { readonly word: string; readonly length: number }[] => [
  { word: "1", length: 1 },
  { word: "fast-path threshold - 1", length: threshold - 1 },
  { word: "threshold", length: threshold },
  { word: "threshold + 1", length: threshold + 1 },
  { word: "200", length: 200 },
];

/** This function gives the text of a length: `1 code unit` or `40 code units`. */
const unitsText = (length: number): string => (length === 1 ? "1 code unit" : `${String(length)} code units`);

/** This function gives a string of `length` code units: ASCII, then the end `end`. */
const stringOf = (end: string, length: number): string => "a".repeat(length - end.length) + end;

/** This function gives the values of a payload: its size, the hex of its last 6 bytes and the start of its SHA-256. */
export function payloadValues(bytes: Uint8Array): readonly string[] {
  const tail = [...bytes.subarray(Math.max(0, bytes.length - 6))].map((byte) => byte.toString(16).padStart(2, "0")).join(" ");
  return [`${String(bytes.length)} bytes`, `tail ${tail}`, `sha256 ${sha256Hex(bytes).slice(0, 16)}`];
}

/** The encoder of `TextEncoder`: the reference of each case. It writes U+FFFD (EF BF BD) for a lone surrogate. */
const reference = new TextEncoder();

/**
 * This function gives the cases of an encoder. `encodePayload` gives the payload bytes of a string, with no frame.
 * `threshold` is the first length in code units that takes the long path. The reversed pair has no case of length 1.
 */
function utf8Cases(call: string, threshold: number, encodePayload: (text: string) => Uint8Array): ValueCase[] {
  const lengths = lengthsOf(threshold);
  const caseOf = (text: string, dims: Readonly<Record<string, string>>, detail: string, control: boolean): ValueCase => ({
    dims,
    detail,
    ...(control ? { control: true } : {}),
    expected: payloadValues(reference.encode(text)),
    run: () => outcomeOf(() => Promise.resolve(payloadValues(encodePayload(text))), 5_000),
  });
  const bad = INPUTS.flatMap((input) =>
    lengths
      .filter((one) => one.length >= input.units.length)
      .map((one) => caseOf(stringOf(input.units, one.length), { input: input.word, length: one.word }, `${input.word} | ${one.word} | ${unitsText(one.length)}, ${call}`, false)),
  );
  const controls = lengths.map((one) =>
    caseOf(one.length === 1 ? "é" : stringOf(PAIR, one.length), { length: one.word }, `valid pair | ${one.word} | ${unitsText(one.length)}, ${call}`, true),
  );
  return [...controls, ...bad];
}

/** This function gives the payload of a `protobufjs` string field: the bytes after the varint length. */
function protobufPayload(text: string): Uint8Array {
  const framed = protobuf.Writer.create().string(text).finish();
  const reader = protobuf.Reader.create(framed);
  const length = reader.uint32();
  return framed.subarray(reader.pos, reader.pos + length);
}

/** This function gives the payload of a MessagePack str: the bytes after the header of the format fixstr, str8, str16 or str32. */
export function msgpackPayload(framed: Uint8Array): Uint8Array {
  const first = framed[0] ?? 0;
  const view = new DataView(framed.buffer, framed.byteOffset, framed.byteLength);
  if (first >= 0xa0 && first <= 0xbf) return framed.subarray(1, 1 + (first & 0x1f));
  if (first === 0xd9) return framed.subarray(2, 2 + view.getUint8(1));
  if (first === 0xda) return framed.subarray(3, 3 + view.getUint16(1));
  if (first === 0xdb) return framed.subarray(5, 5 + view.getUint32(1));
  throw new Error(`The first byte 0x${first.toString(16)} is not the header of a MessagePack str.`);
}

/** The string target of `protobufjs` 8.8.1. `BufferWriter.string` uses `util.utf8.write` below 40 code units, and `Buffer` from 40. */
export const protobufjsUtf8Target: ValueTarget = {
  id: "protobufjs/string",
  package: "protobufjs",
  version: "8.8.1",
  cases: utf8Cases("Writer.string", 40, protobufPayload),
};

/** The string target of `@msgpack/msgpack` 3.1.3. `utf8Encode` uses `utf8EncodeJs` up to 50 code units, and `TextEncoder` from 51. */
export const msgpackUtf8Target: ValueTarget = {
  id: "@msgpack/msgpack/string",
  package: "@msgpack/msgpack",
  version: "3.1.3",
  cases: utf8Cases("encode", 51, (text) => msgpackPayload(encode(text))),
};

/** The packer of the `msgpackr` target. With `useRecords: false`, its output is standard MessagePack. */
const packr = new Packr({ useRecords: false });

/** The string target of `msgpackr` 2.1.4. `pack` writes the bytes in a loop below 64 code units, and uses `Buffer` or `TextEncoder` from 64. */
export const msgpackrUtf8Target: ValueTarget = {
  id: "msgpackr/string",
  package: "msgpackr",
  version: "2.1.4",
  cases: utf8Cases("Packr.pack", 64, (text) => msgpackPayload(packr.pack(text))),
};

/** This function gives the payload of a BSON string in the field `a`. Its length is at byte 7, and its bytes start at byte 11 and end before a NUL. */
export function bsonStringPayload(document: Uint8Array): Uint8Array {
  const length = new DataView(document.buffer, document.byteOffset, document.byteLength).getInt32(7, true);
  return document.subarray(11, 11 + length - 1);
}

/** The string target of `bson` 7.3.4. `serialize` writes ASCII strings of 25 code units or fewer in a loop, and uses `Buffer` from 26. */
export const bsonUtf8Target: ValueTarget = {
  id: "bson/string",
  package: "bson",
  version: "7.3.4",
  cases: utf8Cases("serialize", 26, (text) => bsonStringPayload(serialize({ a: text }))),
};

/** The string target of `@bufbuild/protobuf` 2.17.0. `BinaryWriter.string` has a path for ASCII strings of 32 code units or fewer. */
export const bufbuildUtf8Target: ValueTarget = {
  id: "@bufbuild/protobuf/string",
  package: "@bufbuild/protobuf",
  version: "2.17.0",
  cases: utf8Cases("BinaryWriter.string", 33, (text) => new BinaryReader(new BinaryWriter().string(text).finish()).bytes()),
};

/** The string target of `viem` 2.58.0. `stringToBytes` has a path for strings of 64 code units or fewer. */
export const viemUtf8Target: ValueTarget = {
  id: "viem/string",
  package: "viem",
  version: "2.58.0",
  cases: utf8Cases("stringToBytes", 65, (text) => stringToBytes(text)),
};

/** The string targets with no known fail: each payload is equal to the payload of `TextEncoder`. */
export const cleanUtf8Targets: readonly ValueTarget[] = [msgpackrUtf8Target, bsonUtf8Target, bufbuildUtf8Target, viemUtf8Target];
