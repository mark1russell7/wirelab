/**
 * The probe of the class C039. A client rejects a permitted value form of the spec, or parses it wrong. Each case gives a
 * client one value in such a form, and compares the value that the client read with the value of the spec.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C039";

/** The oracle of C039 is `exactValue` of `values.ts`: the client reads the value of the spec from each permitted form. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The `.proto` parser of `protobufjs` 8.8.1 accepts only
 * the hex prefix `0x` (F0129). `graphql-http` 1.23.1 compares the media type of a reply with a case-sensitive match
 * (F0210).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "protobufjs/hex-literal | number literal | field number 0X1F": "F0129",
  "protobufjs/hex-literal | number literal | default 0X1F": "F0129",
  "graphql-http/content-type | content-type | Application/GraphQL-Response+JSON": "F0210",
};
