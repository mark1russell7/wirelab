/**
 * The sweeps on the binary codecs of `adapter-binary.ts`. They examine a cut message (C017) and a value outside its field
 * (C025). For C053, they examine a message at an offset, and two results of one encoder.
 */
import { decode as msgpackDecode, encode as msgpackEncode } from "@msgpack/msgpack";
import protobuf from "protobufjs";
import { concatBytes } from "../cuts.ts";
import { errorOutcome } from "../outcome.ts";
import { textCodecs, type TextCodec } from "./adapter-binary.ts";
import { jsonText, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";

/** The text of each message. */
const TEXT = "rig text";

/** The control of each codec target: the whole message gives its text. */
const wholeControl = (codec: TextCodec): SweepCase => ({ detail: "control: the whole message", control: true, expected: [jsonText(TEXT)], call: () => Promise.resolve([jsonText(codec.decode(codec.encode(TEXT)))]) });

/** This function tells how `decode` ends: `an error`, or the value that it gives. */
export function decodeText(decode: () => unknown): string {
  try {
    return `the value ${jsonText(decode())}`;
  } catch (error) {
    return errorOutcome(error).kind === "error" ? "an error" : "no error";
  }
}

/**
 * The count of the bytes of the message that a cut can leave with no loss. The ABI fills the last word of a text with zeros
 * after the 8 bytes of the text. The Arrow stream has an end marker of 8 bytes that its specification does not need.
 */
const FILL: Readonly<Record<string, number>> = { ethers: 24, viem: 24, "apache-arrow": 8 };

/** This function decodes the message of `codec` after each cut that loses a byte, and gives each different result. */
function cutResults(codec: TextCodec): readonly string[] {
  const bytes = codec.encode(TEXT);
  const last = bytes.length - (FILL[codec.package] ?? 0);
  const results = Array.from({ length: last - 1 }, (_, index) => ({ cut: index + 1, text: decodeText(() => codec.decode(bytes.slice(0, index + 1))) }));
  const wrong = results.filter((one) => one.text !== "an error");
  return wrong.length === 0 ? ["an error for each cut"] : wrong.map((one) => `cut ${String(one.cut)} gives ${one.text}`);
}

/** The codecs with a fault of C017 that `apache-arrow.ts` examines. */
const WITH_OWN_CUTS = ["apache-arrow"];

/** The targets of C017: a message that ends at each byte before its end gives an error. */
export const codecCutTargets: readonly ValueTarget[] = textCodecs
  .filter((codec) => !WITH_OWN_CUTS.includes(codec.package))
  .map((codec) => sweepTarget(codec.package, "cut-messages", [wholeControl(codec), { dims: { cut: "inside the payload" }, detail: "each cut of a message with one text", expected: ["an error for each cut"], call: () => Promise.resolve(cutResults(codec)) }]));

/** This function decodes the message of `codec` from a view that starts at `offset` of a larger buffer with other bytes. */
function atOffset(codec: TextCodec, offset: number): readonly string[] {
  const bytes = codec.encode(TEXT);
  const buffer = concatBytes([new Uint8Array(offset).fill(0xff), bytes, new Uint8Array(4).fill(0xff)]);
  return [jsonText(codec.decode(buffer.subarray(offset, offset + bytes.length)))];
}

/** This function encodes two texts, and decodes the first message after the second encode. */
function twoMessages(codec: TextCodec): readonly string[] {
  const first = codec.encode(TEXT);
  codec.encode("other bytes of the encoder");
  return [jsonText(codec.decode(first))];
}

/** The targets of C053: a view at an offset gives the same text, and an encode does not change an earlier result. */
export const codecContractTargets: readonly ValueTarget[] = textCodecs.map((codec) =>
  sweepTarget(codec.package, "codec-contract", [
    wholeControl(codec),
    ...[1, 2].map((offset): SweepCase => ({ dims: { contract: "offset", offset: String(offset) }, detail: `a view at the offset ${String(offset)}`, expected: [jsonText(TEXT)], call: () => Promise.resolve(atOffset(codec, offset)) })),
    { dims: { contract: "return value" }, detail: "the first result after a second encode", expected: [jsonText(TEXT)], call: () => Promise.resolve(twoMessages(codec)) },
  ]),
);

/** The message of `protobufjs` with one field for each integer type of 32 bits. */
const { root } = protobuf.parse('syntax = "proto3"; message Rig { int32 n = 1; uint32 u = 2; string s = 3; sint32 z = 4; fixed32 f = 5; sfixed32 g = 6; }');

/** The smallest and the largest value of each field of `Rig` with 32 bits. A repair of the range check keeps each of them. */
const RANGE_EDGES: readonly (readonly [field: string, value: number])[] = [
  ...["n", "z", "g"].flatMap((field) => [[field, -(2 ** 31)], [field, 2 ** 31 - 1]] as const),
  ...["u", "f"].flatMap((field) => [[field, 0], [field, 2 ** 32 - 1]] as const),
];

/** This function gives the result of `roundTrip` for `value`: the same value, an error, or a changed value. */
function kept(value: number | Date, roundTrip: () => unknown): string {
  const text = decodeText(roundTrip);
  if (text === "an error") return "kept or refused";
  return text === `the value ${jsonText(value)}` ? "kept or refused" : `changed: ${text}`;
}

/**
 * This function writes `value` in the field `field` of a message of `protobufjs` and reads it. `encode` does not examine
 * its input, so the function calls `verify` first, as the documentation of `protobufjs` tells.
 */
const protobufField = (field: string, value: number) => (): unknown => {
  const type = root.lookupType("Rig");
  const problem = type.verify({ [field]: value });
  if (problem !== null) throw new RangeError(problem);
  return (type.decode(type.encode(type.create({ [field]: value })).finish()) as unknown as Readonly<Record<string, unknown>>)[field];
};

/** This function writes `value` with `@msgpack/msgpack` and reads it. */
const msgpackValue = (value: unknown) => (): unknown => msgpackDecode(msgpackEncode(value));

/** The targets of C025: a value outside the range of its field gives an error, or it comes back with no change. */
export const fieldRangeTargets: readonly ValueTarget[] = [
  sweepTarget("@msgpack/msgpack", "field-range", [
    { detail: "control: the number 1", control: true, expected: ["kept or refused"], call: () => Promise.resolve([kept(1, msgpackValue(1))]) },
    { dims: { badValue: "2^53+1", field: "int64" }, detail: "2^53+1 as a bigint, with the option useBigInt64", expected: ["the value 9007199254740993"], call: () => Promise.resolve([decodeText(() => String(msgpackDecode(msgpackEncode(2n ** 53n + 1n, { useBigInt64: true }), { useBigInt64: true }))).replaceAll('"', "")]) },
    { dims: { field: "int64" }, detail: "an integer above the range of a uint64", expected: ["kept or refused"], call: () => Promise.resolve([kept(2 ** 65, msgpackValue(2 ** 65))]) },
    { dims: { badValue: "NaN date", field: "datetime" }, detail: "a Date with no time", expected: ["kept or refused"], call: () => Promise.resolve([kept(new Date(Number.NaN), msgpackValue(new Date(Number.NaN)))]) },
  ]),
  sweepTarget("protobufjs", "field-range", [
    { detail: "control: the number 1 in an int32", control: true, expected: ["kept or refused"], call: () => Promise.resolve([kept(1, protobufField("n", 1))]) },
    { detail: "control: the smallest and the largest value of each type of 32 bits", control: true, expected: RANGE_EDGES.map(([, value]) => `the value ${jsonText(value)}`), call: () => Promise.resolve(RANGE_EDGES.map(([field, value]) => decodeText(protobufField(field, value)))) },
    { dims: { badValue: "2^31", field: "int32" }, detail: "2^31 in an int32", expected: ["kept or refused"], call: () => Promise.resolve([kept(2 ** 31, protobufField("n", 2 ** 31))]) },
    { dims: { badValue: "2^32+1", field: "uint32" }, detail: "2^32+1 in a uint32", expected: ["kept or refused"], call: () => Promise.resolve([kept(2 ** 32 + 1, protobufField("u", 2 ** 32 + 1))]) },
    { dims: { badValue: "2^31" }, detail: "2^31 in a sint32", expected: ["kept or refused"], call: () => Promise.resolve([kept(2 ** 31, protobufField("z", 2 ** 31))]) },
    { dims: { badValue: "2^32+1" }, detail: "2^32+1 in a fixed32", expected: ["kept or refused"], call: () => Promise.resolve([kept(2 ** 32 + 1, protobufField("f", 2 ** 32 + 1))]) },
    { dims: { badValue: "2^31" }, detail: "2^31 in an sfixed32", expected: ["kept or refused"], call: () => Promise.resolve([kept(2 ** 31, protobufField("g", 2 ** 31))]) },
  ]),
];
