/**
 * The probe of the class C005. A call of `close()` or a failed try leaves a socket or a request of the connection
 * running. Each case closes a client on a peer in memory, or lets its try fail, and gives each resource that is still
 * open.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C005";

/** The oracle of C005 is `exactValue` of `values.ts`: no resource of the client is open after the close. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The transport `Fetch` of `engine.io-client` 6.6.8
 * gives no abort signal to its requests, so `close()` leaves each held request in flight (F0031). The transport
 * Server-Sent Events of `@microsoft/signalr` 11.0.0 does not close an `EventSource` that fails before its open (F0104).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "engine.io-client/fetch-close | open | the peer holds the long poll": "F0031",
  "engine.io-client/fetch-close | open | the peer holds the close POST": "F0031",
  "engine.io-client/fetch-close | connecting | the peer holds the handshake": "F0031",
  "@microsoft/signalr/sse-connect | connecting | an error before the open": "F0104",
};
