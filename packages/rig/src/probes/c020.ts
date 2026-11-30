/**
 * The probe of the class C020: a declared region (offset, length or size) outside its container, or below its
 * minimum, is accepted. Each crafted input declares such a region, so a correct reader raises an error.
 */
import type { DecodeLimits, DecodeOutcome } from "../decode-run.ts";
import { runDecodeProbe, type DecodeRun } from "../decode-probe.ts";
import type { Verdict } from "../outcome.ts";
import type { DecodeTarget } from "../targets/target.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C020";

/** The dimensions of the matrix of C020, in the order of a cell. */
export const DIMENSIONS = ["region", "badValue"] as const;

/** The limits of one decode. A crafted input of C020 is small, so a slow decode is a different class (C021). */
export const LIMITS: DecodeLimits = { timeMs: 5_000, heapMb: 256 };

/**
 * This function is the oracle of C020: a region outside its container gives an error. A value is a fail, because its
 * rows come from bytes outside the region or are undefined. A timeout or the heap limit is inconclusive.
 */
export function errorOnBadRegion(outcome: DecodeOutcome): Verdict {
  if (outcome.kind === "error") return "pass";
  if (outcome.kind === "value") return "fail";
  return "inconclusive";
}

/** This function starts the probe on each target and gives its run. */
export function runProbe(targets: readonly DecodeTarget[]): Promise<DecodeRun> {
  return runDecodeProbe(CLASS_ID, DIMENSIONS, targets, errorOnBadRegion, LIMITS);
}
