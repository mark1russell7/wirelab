/**
 * The probe of the class C018. A decoder advances by the bytes that it parsed, not by the declared length, so a frame
 * boundary moves. Each case gives one stream of frames to a reader of the package and to a reference reader.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C018";

/**
 * The oracle of C018 is `exactValue` of `values.ts`. The reader of the package gives exactly the lines of a reference
 * reader that frames the same bytes by the declared length of each frame.
 */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The stream reader of `apache-arrow` 21.2.0 drops a
 * message of an unknown header type, but not its body (F0197). The field `streamDecode.bytes` of `dns-packet` 5.6.1
 * does not count the 2-byte length of the frame (F0216). After a stray closing brace, the IPC transport of `viem` 2.58.0
 * finds no later reply (F0152).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "apache-arrow/stream-frames | declared length of a body | message that the reader skips | tableFromIPC of a Tensor message whose body is a RecordBatch message, before the RecordBatch":
    "F0197",
  "apache-arrow/stream-frames | declared length of a body | message that the reader skips | tableFromIPC of a SparseTensor message whose body is a RecordBatch message, before the RecordBatch":
    "F0197",
  "apache-arrow/stream-frames | declared length of a body | message that the reader skips | tableFromIPC of a Tensor message whose body is 16 zero bytes, before the RecordBatch":
    "F0197",
  "dns-packet/stream-frames | declared length of a frame | 2 stream messages, the reader moves by streamDecode.bytes": "F0216",
  "dns-packet/stream-frames | declared length of a frame | 3 stream messages, the reader moves by streamDecode.bytes": "F0216",
  "viem/ipc-frames | separator of a batch | the peer writes a stray closing brace before its first reply": "F0152",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
