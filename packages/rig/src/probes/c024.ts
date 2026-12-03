/**
 * The probe of the class C024: an encode then a decode does not give the value back, or two equal paths give different
 * values. Each case compares one call with its reference: the value before the encode, or the result of the other path.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C024";

/** The oracle of C024 is `exactValue` of `values.ts`: the value of the call is the value of the reference. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `bson` 7.3.4 drops the JS flag `s` (F0160), and its
 * `calculateObjectSize` counts each view as binary while `serialize` writes it as a document (F0161). `msgpackr` 2.1.4
 * throws for an object that refers to itself with `useRecords: false` (F0201). `protobufjs` 8.8.1 reads a bytes default
 * that looks like base64 as base64 (F0127). `viem` 2.58.0 trims zero nibbles of a hex value, not zero bytes (F0156).
 * `graphql-request` 7.4.0 changes the string literals of a GET query (F0179).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "bson/round-trip | regex flags | /a/s, serialize then deserialize": "F0160",
  "bson/round-trip | regex flags | /a/ims, serialize then deserialize": "F0160",
  "bson/round-trip | typed array | Uint16Array, calculateObjectSize and serialize": "F0161",
  "bson/round-trip | typed array | Float64Array, calculateObjectSize and serialize": "F0161",
  "bson/round-trip | DataView | DataView, calculateObjectSize and serialize": "F0161",
  "bson/round-trip | ArrayBuffer | ArrayBuffer, calculateObjectSize and serialize": "F0161",
  "msgpackr/structured-clone | self reference | object, useRecords false": "F0201",
  'protobufjs/bytes-default | string default of bytes | "test", parse then resolve': "F0127",
  'protobufjs/bytes-default | string default of bytes | "abcd", parse then resolve': "F0127",
  "viem/trim | hex vs bytes | 0x1020 to the right, trim": "F0156",
  "viem/trim | hex vs bytes | 0x1230 to the right, trim": "F0156",
  'graphql-request/get | query text with # or , | "C# tips", method GET': "F0179",
  'graphql-request/get | query text with # or , | "a, b", method GET': "F0179",
  'graphql-request/get | query text with # or , | "a  b", method GET': "F0179",
};
