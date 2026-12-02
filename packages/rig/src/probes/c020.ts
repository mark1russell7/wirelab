/**
 * The probe of the class C020: a declared region (offset, length or size) outside its container, or below its
 * minimum, is accepted. Each crafted input declares such a region, so a correct reader raises an error.
 */
import type { DecodeLimits, DecodeOutcome, DecodeVia } from "../decode-run.ts";
import { decodeFailLines, runDecodeProbe, type DecodeRun } from "../decode-probe.ts";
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

/**
 * This function starts the probe on each target and gives its run. With `via` set to `wire`, the decoder reads each
 * input from a scripted peer on the route of the rung.
 */
export function runProbe(targets: readonly DecodeTarget[], via: DecodeVia = "memory"): Promise<DecodeRun> {
  return runDecodeProbe(CLASS_ID, DIMENSIONS, targets, errorOnBadRegion, LIMITS, via);
}

/**
 * The known instances on `apache-arrow` 21.2.0: F0199 (apache/arrow-js#548), F0239 (#556: the value offsets of a Utf8
 * column) and F0240 (#557: a column shorter than its batch). The release reads each crafted region with no error.
 */
export const KNOWN_ARROW_FAILS: readonly string[] = [
  "apache-arrow/ipc-regions | buffer of a column | end past the body | the data of x ends 8 bytes after the body",
  "apache-arrow/ipc-regions | nested container size | end past the body | the batch and each column declare 6 rows, and the buffers hold 4",
  "apache-arrow/ipc-regions | nested field | end past the body | the last value offset of s ends 8 bytes after its data",
  "apache-arrow/ipc-regions | nested field | start past the data | the value 3 of s starts 8 bytes after its data",
  "apache-arrow/ipc-regions | nested field | size below the minimum | the value 2 of s has size -1",
  "apache-arrow/ipc-regions | nested container size | size below the minimum | the column x declares 2 rows in a batch of 4",
  "apache-arrow/ipc-regions | nested container size | size 0 | the column x declares 0 rows in a batch of 4",
];

/** The count of the crafted inputs of `apache-arrow/ipc-regions`. Each one is a fail on `apache-arrow` 21.2.0. */
export const ARROW_RESULT_COUNT = 10;

/**
 * This function gives each difference between a run on `apache-arrow` 21.2.0 and its known fails. A difference is a
 * known instance that does not fail, a result that is not a fail, or a wrong count of results.
 */
export function knownArrowProblems(run: DecodeRun): string[] {
  const fails = decodeFailLines(run);
  return [
    ...KNOWN_ARROW_FAILS.filter((line) => !fails.includes(line)).map((line) => `not a fail: ${line}`),
    ...run.results.filter((one) => one.verdict !== "fail").map((one) => `${one.target} | ${one.cell} | ${one.variant}: ${one.verdict}, ${one.outcome}`),
    ...(run.results.length === ARROW_RESULT_COUNT ? [] : [`${String(run.results.length)} results, not ${String(ARROW_RESULT_COUNT)}`]),
  ];
}
