/**
 * The probe of the class C044. A client uses a number from the peer or the app with no range or NaN check. Each case
 * starts a client on a fake clock. The case reads the delay of each timer or the order of a rank. C044 is a security class.
 * Thus each target is a package with a public finding of the class.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C044";

/** The oracle of C044 is `exactValue` of `values.ts`: each number reaches a timer or a sort in its valid range. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. Each finding has a public upstream report.
 * `engine.io-client` 6.6.8 starts its heartbeat timer with a delay above 2^31-1 ms (F0028). The reconnect timer of
 * `socket.io-client` 4.8.4 waits 0 ms after many tries (F0063). In `viem` 2.58.0, a NaN score keeps a failing
 * transport first (F0158).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "engine.io-client/heartbeat-delay | ping interval + timeout | peer | pingInterval 25000 and pingTimeout 2147483647 in the handshake": "F0028",
  "socket.io-client/reconnect-delay | backoff attempt | the reconnects 1016 to 1025": "F0063",
  "viem/fallback-rank | latency score | peer | each ping takes 0 ms on a clock that does not move": "F0158",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
