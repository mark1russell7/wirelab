/**
 * The probe of the class C052. A library writes into an object that the app passed in. Each case starts a function in
 * memory and compares the text form of its input before and after the call.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C052";

/** The oracle of C052 is `exactValue` of `values.ts`: the input stays unchanged and the call gives the documented result. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `tus-js-client` 4.3.1 writes the URL of each part into
 * the boundaries of the app when it resumes a parallel upload (F0192). Release 5.0.0-pre3 copies them. `phoenix` 1.8.17
 * removes the left metas from the state that `Presence.syncDiff` gets, and gives back a state from `syncState` as the same
 * object (F0206).
 *
 * `dns-packet` 5.6.1 adds empty sections to the packet (F0261). `mqtt` 5.17.0 writes the generated client
 * id into the options (F0262). `@supabase/realtime-js` 2.119.2 writes the defaults into the options of a channel (F0263).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "tus-js-client/parallel-boundaries | options array of objects | a resumed parallel upload": "F0192",
  "phoenix/presence | state object | syncDiff of a state from syncState": "F0206",
  "phoenix/presence | state object | syncDiff of a plain state": "F0206",
  "dns-packet/packet | packet object | encode of a query with only questions": "F0261",
  "dns-packet/packet | packet object | streamEncode of a query with only questions": "F0261",
  "mqtt/connect | options object | connect with only options": "F0262",
  "realtime-js/channel-options | options object | the options of a channel": "F0263",
  "realtime-js/channel-options | options object | frozen options of a channel": "F0263",
};
