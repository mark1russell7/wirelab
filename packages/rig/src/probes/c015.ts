/**
 * The probe of the class C015. A close code or a reason is not checked against the limits of RFC 6455 before close().
 * Each case makes one close with a code or a reason of the class, and gives the result, the state and the end.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C015";

/**
 * The oracle of C015 is `exactValue` of `values.ts`. A WebSocket API gives exactly the lines of the native `WebSocket`.
 * A close that a library makes for the app gives exactly the lines of the oracle of the class.
 */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. A `webSocket` subject of `rxjs` 7.8.2 gives a bad
 * code or reason of `error()` to `close()`. Then it throws and keeps the socket open (F0003). The method `close()` of
 * `partysocket` 1.3.0 catches the throw of the inner socket. It gives the state CLOSED and keeps the socket open (F0038).
 * The calls `close(0)` and `close(NaN)` of `sockjs-client` 1.6.1 do not throw, and close with the code 1000 (F0092).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "rxjs/websocket-error-close | code 999 | error({ code, reason }) with 999 after the open": "F0003",
  "rxjs/websocket-error-close | code 1005 | error({ code, reason }) with 1005 after the open": "F0003",
  "rxjs/websocket-error-close | code 5000 | error({ code, reason }) with 5000 after the open": "F0003",
  "rxjs/websocket-error-close | reason 124 ASCII bytes | error({ code, reason }) with 1000, 124 ASCII bytes after the open": "F0003",
  "partysocket/close-args | code 0 | close(0) after the open": "F0038",
  "partysocket/close-args | code NaN | close(NaN) after the open": "F0038",
  "partysocket/close-args | code 999 | close(999) after the open": "F0038",
  "partysocket/close-args | code 1005 | close(1005) after the open": "F0038",
  "partysocket/close-args | code 2999 | close(2999) after the open": "F0038",
  "partysocket/close-args | code 5000 | close(5000) after the open": "F0038",
  "partysocket/close-args | reason 124 ASCII bytes | close(1000, 124 ASCII bytes) after the open": "F0038",
  "sockjs-client/close-args | code 0 | close(0) after the open on xhr-streaming": "F0092",
  "sockjs-client/close-args | code NaN | close(NaN) after the open on xhr-streaming": "F0092",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
