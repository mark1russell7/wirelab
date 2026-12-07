/**
 * The probe of the class C042. An option of a call is lost or leaks into another call. Or the option has a different
 * effect in another call form. Each case compares one call with its reference: the other call form, or the option of the caller.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C042";

/** The oracle of C042 is `exactValue` of `values.ts`: the value of the call is the value of the reference. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `graphql-request` 7.4.0 sends a mutation with GET
 * when `excludeOperationName` is set (F0176). Its `batchRequests` keeps the method GET for a mutation, so the request
 * has a body and `fetch` refuses it (F0177). Its `rawRequest` with an options object gives the response middleware no
 * variables (F0183). `aws4fetch` 1.0.20 throws for a GET or HEAD `Request` with a `Content-Type` (F0193). It drops
 * the signal and the redirect mode of a `Request` (F0194). `partysocket` 1.3.0 gives the path back to its own check,
 * which throws (F0041). Its second `updateProperties` call undoes the first, and each call makes a new id (F0042).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "graphql-request/option-forms | method | request() of a mutation, method GET, excludeOperationName": "F0176",
  "graphql-request/option-forms | method | batchRequests() of a mutation, method GET": "F0177",
  "graphql-request/option-forms | variables | rawRequest() with an options object": "F0183",
  "aws4fetch/sign | method | a Request, GET with Content-Type": "F0193",
  "aws4fetch/sign | method | a Request, HEAD with Content-Type": "F0193",
  "aws4fetch/sign | redirect | a Request, redirect manual": "F0194",
  "aws4fetch/sign | signal | a Request, abort after sign": "F0194",
  "partysocket/update-properties | path | made with a path, new room": "F0041",
  "partysocket/update-properties | merge | new party, then new room": "F0042",
  "partysocket/update-properties | id | made with no id, new room": "F0042",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
