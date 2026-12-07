/**
 * The probe of the class C036. A text decoder gives a different string than a strict UTF-8 decoder. Each case
 * compares the text of the client with the text of a WHATWG `TextDecoder` for the same bytes.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C036";

/** The oracle of C036 is `exactValue` of `values.ts`: the text of the client is the text of the reference. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `ethers` 6.17.0 drops the valid bytes after a
 * truncated sequence when a byte that is not a continuation byte follows it (F0134). `@microsoft/signalr` 11.0.0
 * decodes the handshake of a binary frame as Latin-1, so each non-ASCII character changes (F0107).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "ethers/to-utf8-string | truncated then valid bytes | short | E2 41": "F0134",
  "ethers/to-utf8-string | truncated then valid bytes | long | 200 ASCII bytes, then E2 41": "F0134",
  "@microsoft/signalr/handshake | non-ASCII in a handshake | binary frame": "F0107",
  "@microsoft/signalr/handshake | leading U+FEFF | binary frame": "F0107",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
