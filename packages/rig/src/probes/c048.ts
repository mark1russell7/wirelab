/**
 * The probe of the class C048. A value that a client derives from a URL is wrong. Each case compares the value of the
 * client with its reference: the WHATWG URL parse of the same URL, plus the documented rule of the client.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C048";

/** The oracle of C048 is `exactValue` of `values.ts`: the value of the client is the value of the reference. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `aws4fetch` 1.0.20 guesses the service and the
 * region of a bucket in a dash host from the bucket name (F0195). It guesses the service `s3-accesspoint` for an access
 * point host (F0196). `sockjs-client` 1.6.1 drops the end of a query with a second `?` (F0099). `socket.io-client`
 * 4.8.4 gives `undefined//host` for a URL with no scheme in Node.js (F0061).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "aws4fetch/guess | region | virtual-hosted style, dash host": "F0195",
  "aws4fetch/guess | service | access point host": "F0196",
  "sockjs-client/add-path | query | a second ? in the query": "F0099",
  "socket.io-client/lookup | scheme | no scheme": "F0061",
};
