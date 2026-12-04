/**
 * The probe of the class C009. A thrown or rejected value that is not an `Error` is mishandled. Each case makes one call
 * that fails with such a value, and gives how the call settles.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C009";

/** The oracle of C009 is `exactValue` of `values.ts`: each failed call rejects, and a library gives an `Error` for its own failures. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `birpc` 4.2.0 tests the truth of a thrown value, so a
 * falsy value gives the caller a success (F0186). The WebSocket transport of `@microsoft/signalr` 11.0.0 rejects with a
 * string when its socket is not open (F0106).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "birpc/thrown-value | remote function | throws undefined": "F0186",
  "birpc/thrown-value | remote function | throws null": "F0186",
  "birpc/thrown-value | remote function | throws 0": "F0186",
  "birpc/thrown-value | remote function | throws ''": "F0186",
  "birpc/thrown-value | remote function | throws false": "F0186",
  "birpc/thrown-value | remote function | Promise.reject() with no reason": "F0186",
  "@microsoft/signalr/transport-send | transport send | calls while the socket closes": "F0106",
};
