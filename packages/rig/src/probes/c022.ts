/**
 * The probe of the class C022: a decoder ignores a flag of a frame or a schema that changes the decode. Each case gives
 * the decoder an input with a flag value, for example `Schema.endianness = Big` of Arrow IPC. The decoder refuses the
 * input, or it decodes the exact values with the rule of the flag.
 */
import type { ValueTarget } from "../targets/target.ts";
import { refusedOrExact, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C022";

/** This function starts the probe on `targets` and gives each result. The judge is `refusedOrExact` of `values.ts`. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, refusedOrExact);
}

/**
 * The finding of each case that fails on the versions of the rig. `apache-arrow` 21.2.0 does not read
 * `Schema.endianness`, so it reads a big-endian stream or file as little endian (F0200).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "apache-arrow/ipc-endianness | stream | Schema.endianness Big, big-endian body | tableFromIPC": "F0200",
  "apache-arrow/ipc-endianness | file | Schema.endianness Big, big-endian body | tableFromIPC": "F0200",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
