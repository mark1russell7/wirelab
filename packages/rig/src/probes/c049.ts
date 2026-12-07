/**
 * The probe of the class C049. A client does not send its credentials on a path that needs them. Each case gives a
 * client one credential and one path, and a peer records the credential of each message. A correct client sends the
 * credential on the first join and on each request of each transport.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C049";

/** The oracle of C049 is `exactValue` of `values.ts`: the peer sees the credential on each message of the case. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. With an `accessToken` callback, the first join of
 * `@supabase/realtime-js` has no token (F0017). With `withCredentials: false`, the transport `Fetch` of
 * `engine.io-client` 6.6.8 sends no same-origin cookie (F0025).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "realtime-js/join-token | access token | first join | an accessToken callback, then subscribe()": "F0017",
  "engine.io-client/fetch-cookie | same-origin cookie | fetch transport | the Fetch transport with withCredentials false, on the origin of the page": "F0025",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
