/**
 * The probe of the class C030. The client exceeds or miscounts a limit that the peer announced. Each case gives a client
 * one limit of a peer and one call, and the peer measures each packet that the client sends.
 */
import type { Outcome, Verdict } from "../outcome.ts";
import type { ValueTarget } from "../targets/target.ts";
import { runValueCases, sameValues, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C030";

/**
 * This function is the oracle of C030. The peer gets the packets of a correct client, and no packet goes past a limit.
 * An error of the call is a pass, because the client refuses to go past the limit. Each other value is a fail. A
 * timeout is inconclusive.
 */
export function keepsAnnouncedLimit(outcome: Outcome, expected: readonly string[]): Verdict {
  if (outcome.kind === "timeout") return "inconclusive";
  return outcome.kind === "error" || sameValues(outcome, expected) ? "pass" : "fail";
}

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, keepsAnnouncedLimit);
}

/**
 * The finding of each case that fails on the versions of the rig. `mqtt` 5.16.1 reads no limit of the CONNACK for its
 * own packets (F0082, F0083, F0118 and F0119). `engine.io-client` 6.6.8 counts base64 with too few bytes (F0024). The
 * decoder of `socket.io-client` 4.8.4 refuses an event with 11 attachments (F0067).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "mqtt/connack-limits | maximum packet size | limit + 1 | a PUBLISH of 65 bytes, Maximum Packet Size 64": "F0083",
  "mqtt/connack-limits | maximum packet size | limit + 1 | a SUBSCRIBE of 65 bytes, Maximum Packet Size 64": "F0083",
  "mqtt/connack-limits | receive maximum | limit + 1 | 3 QoS 1 publishes at once, Receive Maximum 2": "F0082",
  "mqtt/connack-limits | maximum QoS | limit + 1 | a publish at QoS 2, Maximum QoS 1": "F0118",
  "mqtt/connack-limits | retain available | 1 | a publish with retain true, Retain Available 0": "F0119",
  "engine.io-client/max-payload | max payload with base64 | limit + 1 | 2 binary messages of 300 bytes, a batch of 803 bytes, maxPayload 802": "F0024",
  "socket.io-client/attachments | attachment count | limit + 1 | an event with 11 binary attachments": "F0067",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
