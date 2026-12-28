/**
 * The probe of the class C056. A runtime import of a package is not a declared dependency. Each case loads the package in
 * the layout of one package manager, in the temp folder, and builds a client.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C056";

/** The oracle of C056 is `exactValue` of `values.ts`: the build gives a connection in each layout. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `@microsoft/signalr` 11.0.0 loads `tough-cookie` at run
 * time, but its `package.json` does not declare it (F0109). A flat layout has the module of `fetch-cookie`, so only the
 * strict layout fails.
 *
 * The entry `utilities/subscriptions/relay` of `@apollo/client` 4.3.8 imports `relay-runtime`, and the `package.json` names
 * it nowhere. C056 has no arm with a fix, so a row of the roadmap has the instance (`SWEEP_WAITS`).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "@microsoft/signalr/strict-layout | pnpm strict | main | build of a hub connection": "F0109",
  "@apollo/client/entries | npm | each export | import and require of each entry": "W26-R140",
  "@apollo/client/entries | pnpm strict | each export | import and require of each entry": "W26-R140",
};
