/**
 * The probe of the class C051. A missing optional global gives a `ReferenceError`, not the documented fallback or
 * error. Each case removes one global for one call in memory and compares the result with the documented result.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C051";

/** The oracle of C051 is `exactValue` of `values.ts`: the result of the call is the documented result. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `rxjs` 7.8.2 reads the bare name `WebSocket`, so the
 * subject throws a `ReferenceError` before its own error (F0012). `partysocket` 1.3.0 reads `crypto?.randomUUID`, so
 * the `ReferenceError` comes before its own UUID fallback (F0051).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "rxjs/web-socket | WebSocket | absent, with no WebSocketCtor": "F0012",
  "partysocket/id | crypto | absent, no id": "F0051",
};
