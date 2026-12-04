/**
 * The probe of the class C002. A wire key `__proto__` written by assignment replaces the prototype of the result. Each
 * case compares the prototype and the own keys of the result with the reference.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C002";

/** The oracle of C002 is `exactValue` of `values.ts`: the shape of the result is the shape of the reference. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `@supabase/realtime-js` 2.119.2 builds the presence
 * state by assignment, so the key `__proto__` replaces the prototype of the result and hides the presence (F0013).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "@supabase/realtime-js/presence-state | __proto__ | only key": "F0013",
  "@supabase/realtime-js/presence-state | __proto__ | after a plain key": "F0013",
};
