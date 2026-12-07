/**
 * The probe of the class C023: a reader accepts a message with no earlier state, or a replacement of the state. Each case
 * gives the reader a stream or a file with a bad dictionary or schema. The dictionary or the schema is missing, sent
 * twice or sent after its use. The reader refuses the input, or it reads the exact values.
 */
import type { ValueTarget } from "../targets/target.ts";
import { refusedOrExact, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C023";

/** This function starts the probe on `targets` and gives each result. The judge is `refusedOrExact` of `values.ts`. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, refusedOrExact);
}

/**
 * The finding of each case that fails on the versions of the rig. `VectorLoader.readDictionary()` of `apache-arrow`
 * 21.2.0 does not check that the dictionary of a field came before the RecordBatch. So a stream or a file with no
 * dictionary, and a stream with the dictionary after the batch, read as null (F0146). The file reader replaces a
 * dictionary (F0148). The stream reader takes a second Schema message (F0252).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "apache-arrow/ipc-state | stream | dictionary never sent | tableFromIPC": "F0146",
  "apache-arrow/ipc-state | stream | dictionary sent after use | tableFromIPC": "F0146",
  "apache-arrow/ipc-state | stream | schema sent twice | tableFromIPC": "F0252",
  "apache-arrow/ipc-state | file | dictionary never sent | tableFromIPC": "F0146",
  "apache-arrow/ipc-state | file | dictionary sent twice | tableFromIPC": "F0148",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
