/**
 * The probe of the class C002: a wire key `__proto__` written by assignment replaces the prototype of the result. Each
 * case decodes one document of the peer, and compares the own keys and the prototype of the decoded fields with the
 * keys of the peer. The decoder keeps each key as an own key, or it refuses the document.
 */
import type { ValueTarget } from "../targets/target.ts";
import { replyLine } from "./replies.ts";
import { refusedOrExact, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C002";

/** The oracle of C002 is `refusedOrExact` of `values.ts`: an error, or the fields with each key of the peer as an own key. */
export { refusedOrExact };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, refusedOrExact);
}

/** A known fail: the finding of the fault, and the outcome text of the case on the version of the rig. */
export interface KnownProtoKeyFail {
  readonly finding: string;
  readonly outcome: string;
}

/**
 * The known fail of each case on the versions of the rig. `DBRef.fromExtendedJSON` of `bson` 7.3.4 copies the fields
 * with `Object.assign`, which writes `__proto__` by assignment. An object value becomes the prototype of
 * `DBRef.fields`, and `null` gives a prototype `null`. In both cases the field is lost (F0253).
 */
export const KNOWN: Readonly<Record<string, KnownProtoKeyFail>> = {
  "bson/proto-keys | record fields | EJSON.parse of a DBRef with the key __proto__ (object)": {
    finding: "F0253",
    outcome: 'value ["keys","prototype an object with the own keys isAdmin"]',
  },
  "bson/proto-keys | record fields | EJSON.parse of a DBRef with the key __proto__ (null)": { finding: "F0253", outcome: 'value ["keys","prototype null"]' },
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}

/** This function gives the line and the outcome of each known fail of `targets`, in the order of the cases. */
export function knownOutcomeLines(targets: readonly ValueTarget[]): string[] {
  return knownFailLines(targets).map((line) => `${line}: ${KNOWN[line]?.outcome ?? ""}`);
}

/** This function gives the line and the outcome of each fail of `results`. */
export function failOutcomeLines(results: readonly ValueResult[]): string[] {
  return results.filter((one) => one.verdict === "fail").map((one) => `${replyLine(one)}: ${one.outcome}`);
}
