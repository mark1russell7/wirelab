/**
 * The probe of the class C021: a reader makes no progress on crafted input and loops with no end. Each crafted input
 * changes a pointer or a count, and the decode ends in a limit of time and heap memory, or raises an error.
 */
import type { DecodeLimits, DecodeOutcome, DecodeVia } from "../decode-run.ts";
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

/**
 * This function starts the probe on each target and gives its run. With `via` set to `wire`, the decoder reads each
 * input from a scripted peer on the route of the rung.
 */
export function runProbe(targets: readonly DecodeTarget[], via: DecodeVia = "memory"): Promise<DecodeRun> {
  return runDecodeProbe(CLASS_ID, DIMENSIONS, targets, endsInLimits, LIMITS, via);
}

/**
 * This function gives the known fails on `apache-arrow` 21.2.0, sorted. The known instance is F0198 (apache/arrow-js#547)
 * in the two sizes. A block that points at the schema also loops (W26-R40). A dictionary block that points at a record
 * batch gives an error, and each count case ends.
 */
export function knownArrowFails(): string[] {
  const variants = ["the record batch block points at the dictionary batch", "the record batch block points at the schema"];
  return ["1 MiB", "small file"]
    .flatMap((size) => variants.map((variant) => `apache-arrow/ipc-loop | pointer to a block of another type | ${size} | ${variant}`))
    .sort();
}
