/**
 * The probe of the class C035: a UTF-16 string becomes invalid UTF-8, or its bytes change with its length. Each case
 * gives a string with a lone surrogate at the end to an encoder, at a length near the threshold of its fast path. The
 * payload bytes are equal to the bytes of `TextEncoder`, which writes U+FFFD (EF BF BD) for a lone surrogate.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C035";

/** The oracle of C035 is `exactValue` of `values.ts`: the payload of the encoder is the payload of `TextEncoder`. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The fast path of each encoder writes a lone surrogate
 * as three bytes (ED A0 80 or ED B0 80), which is not valid UTF-8. The long path writes U+FFFD. `protobufjs` 8.8.1
 * uses its fast path below 40 code units (F0124). `@msgpack/msgpack` 3.1.3 uses it up to 50 code units (F0137).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "protobufjs/string | lone high surrogate | 1 | 1 code unit, Writer.string": "F0124",
  "protobufjs/string | lone high surrogate | fast-path threshold - 1 | 39 code units, Writer.string": "F0124",
  "protobufjs/string | lone low surrogate | 1 | 1 code unit, Writer.string": "F0124",
  "protobufjs/string | lone low surrogate | fast-path threshold - 1 | 39 code units, Writer.string": "F0124",
  "protobufjs/string | reversed pair | fast-path threshold - 1 | 39 code units, Writer.string": "F0124",
  "@msgpack/msgpack/string | lone high surrogate | 1 | 1 code unit, encode": "F0137",
  "@msgpack/msgpack/string | lone high surrogate | fast-path threshold - 1 | 50 code units, encode": "F0137",
  "@msgpack/msgpack/string | lone low surrogate | 1 | 1 code unit, encode": "F0137",
  "@msgpack/msgpack/string | lone low surrogate | fast-path threshold - 1 | 50 code units, encode": "F0137",
  "@msgpack/msgpack/string | reversed pair | fast-path threshold - 1 | 50 code units, encode": "F0137",
};
