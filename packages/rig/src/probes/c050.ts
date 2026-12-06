/**
 * The probe of the class C050. The secure or insecure decision of a client for a URL differs from the Secure Contexts
 * and scheme rules. Each case makes a client for one URL on a page on `https`, and reads the decision. C050 is a
 * security class. Thus each target is a package with a public finding of the class.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C050";

/** The oracle of C050 is `exactValue` of `values.ts`: each decision equals the decision of the spec table. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. Each finding has a public upstream report. On a
 * page on `https`, `sockjs-client` 1.6.1 throws `SecurityError` for `localhost` and the names under `.localhost`
 * (F0093). The reports are sockjs/sockjs-client#645 and sockjs/sockjs-client#730.
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "sockjs-client/secure-page | localhost | http://localhost:3008/echo": "F0093",
  "sockjs-client/secure-page | localhost | http://LOCALHOST": "F0093",
  "sockjs-client/secure-page | localhost | http://localhost.": "F0093",
  "sockjs-client/secure-page | *.localhost | http://app.localhost:3008/echo": "F0093",
  "sockjs-client/secure-page | *.localhost | http://a.b.localhost:8080": "F0093",
};
