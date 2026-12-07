/**
 * The probe of the class C043. An explicit falsy value is treated as absent. Each case starts a client with one falsy
 * value, and compares the result with the documented meaning of that value.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C043";

/** The oracle of C043 is `exactValue` of `values.ts`: the result of the falsy value is its documented result. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The constructor of `Manager` of `socket.io-client`
 * 4.8.4 reads each reconnection option with `||`, so 0 becomes the default (F0059). `@supabase/postgrest-js` 2.119.2
 * gives a JSON scalar body of a failed reply as the error. Thus `null` gives success, and the other values give a falsy
 * error (F0169). `rxjs` 7.8.2 keeps an explicit `undefined` serializer in its config (F0007).
 *
 * `pusher-js` 8.6.0 gives a callback of the client no falsy event data (F0075). `@microsoft/signalr` 11.0.0 does not
 * count a falsy result of a handler (F0111).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "socket.io-client/manager-options | option | 0 | reconnectionAttempts in the constructor": "F0059",
  "socket.io-client/manager-options | option | 0 | reconnectionDelay in the constructor": "F0059",
  "socket.io-client/manager-options | option | 0 | reconnectionDelayMax in the constructor": "F0059",
  "@supabase/postgrest-js/error-body | result | null | a reply 500 with the body null": "F0169",
  "@supabase/postgrest-js/error-body | result | false | a reply 500 with the body false": "F0169",
  "@supabase/postgrest-js/error-body | result | 0 | a reply 500 with the body 0": "F0169",
  "@supabase/postgrest-js/error-body | result | '' | a reply 500 with the body \"\"": "F0169",
  "rxjs/web-socket-serializers | serializer | undefined | an explicit deserializer undefined": "F0007",
  "rxjs/web-socket-serializers | serializer | undefined | an explicit serializer undefined": "F0007",
  "pusher-js/event-data | event data | 0 | a callback of the client": "F0075",
  "pusher-js/event-data | event data | false | a callback of the client": "F0075",
  "pusher-js/event-data | event data | null | a callback of the client": "F0075",
  "pusher-js/event-data | event data | '' | a callback of the client": "F0075",
  "@microsoft/signalr/client-results | result | 0 | two handlers give 0 and 7": "F0111",
  "@microsoft/signalr/client-results | result | 0 | two handlers give 7 and 0": "F0111",
  "@microsoft/signalr/client-results | result | false | two handlers give true and false": "F0111",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
