/**
 * The probe of the class C038. Two different keys map to one storage key. Each case writes two uploads to the URL storage
 * of a client. It finds the uploads of one fingerprint, and compares the fingerprints that it found with that one.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C038";

/** The oracle of C038 is `exactValue` of `values.ts`: the search finds only the uploads of its fingerprint. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The `FileUrlStorage` of `tus-js-client` 4.3.1 and
 * 5.0.0-pre3 searches with the prefix `tus::<fingerprint>` and no `::` at the end. Thus the search for `photo-1` also
 * finds the upload of `photo-12` (F0188).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "tus-js-client/url-storage | url storage | a key and a longer key with the same prefix | find the shorter key": "F0188",
  "tus-js-client-next/url-storage | url storage | a key and a longer key with the same prefix | find the shorter key": "F0188",
};
