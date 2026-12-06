/**
 * The probe of the class C045. The retry and backoff timing of a client is wrong. Each case starts a client on a fake
 * clock or with fixed random draws, and reads the delays that the client schedules. No verdict depends on the wall time.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C045";

/** The oracle of C045 is `exactValue` of `values.ts`: the client schedules the documented delays. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The clients of `partysocket` 1.3.0 have the same
 * first delay (F0047). `@supabase/postgrest-js` reads an HTTP-date as 0 seconds, and obeys a huge Retry-After (F0170).
 * The backoff of `socket.io-client` 4.8.4 drops to 0 ms after many tries (F0063).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "partysocket/reconnect-jitter | 100 clients | no jitter option | the default options": "F0047",
  "postgrest-js/retry-after | 1 client | Retry-After HTTP-date | a 503 with an HTTP-date 5 seconds after the clock, then rows": "F0170",
  "postgrest-js/retry-after | 1 client | huge Retry-After | a 503 with Retry-After 86400, then rows": "F0170",
  "socket.io-client/backoff-overflow | 1 client | the default backoff | the attempts 1016 to 1025": "F0063",
};
