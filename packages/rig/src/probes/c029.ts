/**
 * The probe of the class C029. A value from the app fills a protocol field that the spec reserves or forbids. Each case
 * gives one value to a client, and a peer reads the packet that the client sends.
 */
import type { Outcome, Verdict } from "../outcome.ts";
import type { ValueTarget } from "../targets/target.ts";
import { runValueCases, sameValues, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C029";

/**
 * This function is the oracle of C029. The peer reads a packet that breaks no MUST rule of the spec, with the fields that
 * a correct client sends. A refusal of the value with an error is a pass, because the client sends no packet. Each other
 * value is a fail, for example a PUBLISH that breaks a rule, or an offset that the app gave. A timeout is inconclusive.
 */
export function keepsFieldRules(outcome: Outcome, expected: readonly string[]): Verdict {
  if (outcome.kind === "timeout") return "inconclusive";
  return outcome.kind === "error" || sameValues(outcome, expected) ? "pass" : "fail";
}

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, keepsFieldRules);
}

/**
 * The finding of each case that fails on the versions of the rig. `mqtt` 5.17.0 sends a topic with a wildcard (F0266).
 * It passes each other case, so `FIXED_FAILS` has the lines of F0084, F0088 and F0089. With a pid,
 * `socket.io-client` 4.8.4 takes a string as the last argument of an event as the offset (F0066).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  'mqtt/publish-fields | publish topic | wildcard in Topic Name | publish("c029/+", "c029", {"qos":0})': "F0266",
  'mqtt/publish-fields | publish topic | wildcard in Topic Name | publish("c029/#", "c029", {"qos":1})': "F0266",
  'socket.io-client/recovery-offset | event arguments | last argument read as offset | the last event is ["ticker","hello"]': "F0066",
  'socket.io-client/recovery-offset | event arguments | last argument read as offset | the last event is ["ping"]': "F0066",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
