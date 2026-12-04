/**
 * The probe of the class C040. The default Accept field of a GraphQL client gives a legacy media type the same weight as
 * the preferred one. Each case starts one query in memory, and compares the Accept field of the first request with the
 * value of GraphQL over HTTP.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C040";

/** The oracle of C040 is `exactValue` of `values.ts`: the Accept field of the first request is the value of the spec. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `graphql-http` 1.23.1 sends
 * `application/graphql-response+json, application/json` after the headers of the caller (F0208). `graphql-request` 7.4.0
 * sends the same value when the caller gives no Accept field (F0211). `@urql/core` 6.0.3 sends three more media types
 * with the weight of the preferred type (F0212).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "graphql-http/accept | default | Accept": "F0208",
  "graphql-http/accept | caller headers given | Accept": "F0208",
  "graphql-request/accept | default | Accept": "F0211",
  "@urql/core/accept | default | Accept": "F0212",
};
