/**
 * The probe of the class C006. A listener, a handler or a subscription stays after its operation ends. Each case starts
 * N cycles of an operation on a peer in memory, and compares the registration count of the last cycle with the first.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C006";

/** The oracle of C006 is `exactValue` of `values.ts`: the registration count does not grow from cycle to cycle. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The `throw()` of an iterator of `graphql-ws` 6.4.3 does
 * not dispose its subscription (F0205). Each `connect()` of `@supabase/realtime-js` 2.119.2 adds its connection handlers
 * to the socket again (F0014).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "graphql-ws/iterate | iterator throw() | iterate() and throw()": "F0205",
  "@supabase/realtime-js/connect | reconnect | connect() and disconnect()": "F0014",
};
