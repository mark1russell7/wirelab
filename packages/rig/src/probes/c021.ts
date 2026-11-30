/**
 * The probe of the class C021: a reader makes no progress on crafted input and loops with no end. Each crafted input
 * changes a pointer or a count, and the decode ends in a limit of time and heap memory, or raises an error.
 */
import type { DecodeLimits, DecodeOutcome } from "../decode-run.ts";
import { runDecodeProbe, type DecodeRun } from "../decode-probe.ts";
import type { Verdict } from "../outcome.ts";
import type { DecodeTarget } from "../targets/target.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C021";

/** The dimensions of the matrix of C021, in the order of a cell. */
export const DIMENSIONS = ["input", "size"] as const;

/**
 * The limits of one decode. The valid input of the size `1 MiB` decodes in much less than the time limit, so a decode
 * that reaches the limit makes no progress. The control of each cell shows the time of the valid input.
 */
export const LIMITS: DecodeLimits = { timeMs: 5_000, heapMb: 256 };

/** This function is the oracle of C021: a value or an error in the limits is a pass. A timeout or the heap limit is a fail. */
export function endsInLimits(outcome: DecodeOutcome): Verdict {
  return outcome.kind === "value" || outcome.kind === "error" ? "pass" : "fail";
}

/** This function starts the probe on each target and gives its run. */
export function runProbe(targets: readonly DecodeTarget[]): Promise<DecodeRun> {
  return runDecodeProbe(CLASS_ID, DIMENSIONS, targets, endsInLimits, LIMITS);
}
