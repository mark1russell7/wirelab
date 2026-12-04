/**
 * The probe of the class C010. An exception in one user callback stops the other callbacks. Each case registers callbacks
 * for one event, lets one callback throw, and gives each callback that started.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C010";

/** The oracle of C010 is `exactValue` of `values.ts`: each other callback starts after an exception, as in the DOM `EventTarget`. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The `onmessage` handler of `partysocket` 1.3.0 runs
 * before the listeners with no catch (F0046). `@microsoft/signalr` 11.0.0 calls its `onclose` callbacks in a loop with
 * no catch (F0101).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "partysocket/handler-throws | message | onmessage throws": "F0046",
  "@microsoft/signalr/onclose-throws | close | the first onclose throws": "F0101",
};
