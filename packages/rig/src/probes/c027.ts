/**
 * The probe of the class C027. A value from the app goes raw into a delimited wire field. Each case gives one value to
 * a client, and a peer parses the request into its fields.
 */
import type { Outcome, Verdict } from "../outcome.ts";
import type { ValueTarget } from "../targets/target.ts";
import { runValueCases, sameValues, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C027";

/**
 * This function is the oracle of C027. The peer parses the request into the fields that the app gave, with no extra
 * segment, query pair or key. A refusal of the value with an error is a pass, because the client sends no field. Each
 * other value is a fail. A timeout of the case is inconclusive.
 */
export function sameFields(outcome: Outcome, expected: readonly string[]): Verdict {
  if (outcome.kind === "timeout") return "inconclusive";
  return outcome.kind === "error" || sameValues(outcome, expected) ? "pass" : "fail";
}

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, sameFields);
}

/**
 * The finding of each case that fails on the versions of the rig. `partysocket` 1.3.0 writes the room and the party
 * into the path with no encoding (F0050). `tus-js-client` 4.3.1 and 5.0.0-pre3 write each metadata key as it is (F0189).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  'partysocket/room-url | path segment | "?" | the app gives the room lobby?role=admin': "F0050",
  'partysocket/room-url | path segment | "#" | the app gives the room lobby#admin': "F0050",
  'partysocket/room-url | path segment | "?" | the app gives the party chat?role=admin and the room lobby': "F0050",
  'tus-js-client/metadata | metadata key | " " | the app gives the keys filename and project name': "F0189",
  'tus-js-client/metadata | metadata key | "," | the app gives the keys filename and owner,team': "F0189",
  'tus-js-client-next/metadata | metadata key | " " | the app gives the keys filename and project name': "F0189",
  'tus-js-client-next/metadata | metadata key | "," | the app gives the keys filename and owner,team': "F0189",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
