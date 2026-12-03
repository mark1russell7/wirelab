/**
 * The probe of the class C026: a malformed scalar in a text wire form becomes a default value, with no error. Each case
 * gives one text wrapper of a number, a subtype or base64 to the parser. The parse refuses a bad scalar, or it gives
 * its exact value. It does not give 0, an empty value or a wrapped number.
 */
import type { ValueTarget } from "../targets/target.ts";
import { refusedOrExact, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C026";

/** This function starts the probe on `targets` and gives each result. The judge is `refusedOrExact` of `values.ts`. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, refusedOrExact);
}

/**
 * The finding of each case that fails on the versions of the rig. `bson` 7.3.4 reads a `$binary` subtype with
 * `parseInt` and masks it to one byte, and Node.js drops the bad base64 characters (F0166). The number wrappers and the
 * canonical `$timestamp` keep the low bits of a value outside their type. Also, `parseInt` drops the text after the
 * digits (F0167).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "bson/ejson | $numberInt | 2147483648 | EJSON.parse canonical": "F0167",
  "bson/ejson | $numberInt | 12abc | EJSON.parse canonical": "F0167",
  "bson/ejson | $numberLong | 2^63 | EJSON.parse canonical": "F0167",
  "bson/ejson | $timestamp | 2^32 | EJSON.parse canonical": "F0167",
  "bson/ejson | $numberInt | 12abc | EJSON.parse relaxed": "F0167",
  "bson/ejson | $numberLong | 2^63 | EJSON.parse relaxed": "F0167",
  "bson/ejson | $binary subType | 100 | EJSON.parse canonical": "F0166",
  "bson/ejson | $binary subType | zz | EJSON.parse canonical": "F0166",
  "bson/ejson | $binary base64 | !!!! | EJSON.parse canonical": "F0166",
};
