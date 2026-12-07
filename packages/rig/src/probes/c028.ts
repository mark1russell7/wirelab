/**
 * The probe of the class C028. A structured or special value is written with the wrong codec. Each case gives one value
 * to a client call, and a peer reads the value from the request.
 */
import type { Outcome, Verdict } from "../outcome.ts";
import type { ValueTarget } from "../targets/target.ts";
import { runValueCases, sameValues, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C028";

/**
 * This function is the oracle of C028. The peer reads the value that the app gave, with its documented encoding. A
 * refusal of the value with an error is a pass, because the client sends no value. Each other value is a fail, for
 * example `[object Object]`, `a,b` or the plain JSON of a stream. A timeout of the case is inconclusive.
 */
export function sameEncodedValue(outcome: Outcome, expected: readonly string[]): Verdict {
  if (outcome.kind === "timeout") return "inconclusive";
  return outcome.kind === "error" || sameValues(outcome, expected) ? "pass" : "fail";
}

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, sameEncodedValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `@supabase/postgrest-js` 2.119.2 writes an array or an
 * object filter value as a template string (F0173). With `get: true`, it writes an object argument of `rpc()` in the
 * same way (F0172). `@microsoft/signalr` 11.0.0 sends the second of two adjacent streams as a plain argument (F0100).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  'postgrest-js/filter | query value | array | eq("tags", ["a", "b"]) on a text[] column': "F0173",
  'postgrest-js/filter | query value | object | eq("meta", { plan: "pro" }) on a jsonb column': "F0173",
  'postgrest-js/filter | query value | object | neq("meta", { plan: "pro" }) on a jsonb column': "F0173",
  'postgrest-js/filter | query value | array | match({ tags: ["a", "b"] }) on a text[] column': "F0173",
  'postgrest-js/rpc | rpc GET argument | object | rpc("search_items", {"filter":{"status":"open"}}, { get: true })': "F0172",
  'postgrest-js/rpc | rpc GET argument | array | rpc("search_items", {"rows":[{"sku":"a"}]}, { get: true })': "F0172",
  'signalr/stream-arguments | invoke argument | two adjacent streams | invoke("Upload", stream, stream)': "F0100",
  'signalr/stream-arguments | invoke argument | two adjacent streams | send("Upload", stream, stream)': "F0100",
  'signalr/stream-arguments | invoke argument | two adjacent streams | stream("Upload", stream, stream)': "F0100",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
