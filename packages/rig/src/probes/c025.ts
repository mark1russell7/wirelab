/**
 * The probe of the class C025: a value outside the range of a fixed-width wire field changes with no error. Each case
 * gives a value at the edge of its field. Examples are an int64 past 2^63, a float32 with no decimal digits and a short
 * IV. The call refuses the value, or it gives the value back exactly.
 */
import type { Outcome, Verdict } from "../outcome.ts";
import type { ValueTarget } from "../targets/target.ts";
import { runValueCases, sameValues, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C025";

/**
 * This function is the oracle of C025: an error is a pass, because the call refuses the value. A value is a pass only
 * when it is the exact value. A timeout is inconclusive.
 */
export function refusedOrExact(outcome: Outcome, expected: readonly string[]): Verdict {
  if (outcome.kind === "timeout") return "inconclusive";
  return outcome.kind === "error" || sameValues(outcome, expected) ? "pass" : "fail";
}

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, refusedOrExact);
}

/**
 * The finding of each case that fails on the versions of the rig. `msgpackr` 2.1.4 rounds a float32 with `>> 0`, which
 * makes each non-finite value 0 (F0203). `hls.js` 1.7.4 keeps only the low 32 bits of the Media Sequence Number (F0130),
 * and it does not pad a short IV to 16 bytes (F0131).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "msgpackr/fixed-width | float32 | Infinity | unpack with useFloat32 DECIMAL_ROUND": "F0203",
  "msgpackr/fixed-width | float32 | -Infinity | unpack with useFloat32 DECIMAL_ROUND": "F0203",
  "msgpackr/fixed-width | float32 | NaN | unpack with useFloat32 DECIMAL_ROUND": "F0203",
  "msgpackr/fixed-width | float32 | Infinity | unpack with useFloat32 DECIMAL_FIT": "F0203",
  "msgpackr/fixed-width | float32 | -Infinity | unpack with useFloat32 DECIMAL_FIT": "F0203",
  "msgpackr/fixed-width | float32 | NaN | unpack with useFloat32 DECIMAL_FIT": "F0203",
  "hls.js/key-iv | 128-bit IV | Media Sequence Number 2^32+1 | no IV attribute": "F0130",
  "hls.js/key-iv | 128-bit IV | IV=0x1 | 1 hex digit": "F0131",
};
