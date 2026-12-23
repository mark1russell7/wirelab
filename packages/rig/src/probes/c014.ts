/**
 * The probe of the class C014. The terminal events of a WebSocket-like API differ from those of the WHATWG `WebSocket`.
 * Each case starts one peer script and gives the `open`, `error` and `close` events of the client.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C014";

/** The oracle of C014 is `exactValue` of `values.ts`: the client gives exactly the events of the native `WebSocket`. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. An unsubscribe of `rxjs` 7.8.2 closes the socket with
 * no call of the `closingObserver` (F0005). In Node.js and React Native, `partysocket` 1.3.0 gives "unknown reason" for
 * an empty reason, and `wasClean` true for an unclean close (F0044). A close() before its inner socket exists gives no
 * close event (F0045). A close() while its inner socket connects gives a clean close 1000 and no error event (F0267). In
 * a browser, its own close events have the code "close" and an `Event` as the reason (F0037). A close() of
 * `sockjs-client` 1.6.1 while it connects gives close 1000 with `wasClean` true (F0094). Its close() after the open with
 * no reason gives the reason "Normal closure" (F0268).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "rxjs/websocket-close | close by unsubscribe | unsubscribe() of the last subscriber after the open": "F0005",
  "partysocket/ws-node | empty reason | close(1000) after the open, with no reason": "F0044",
  "partysocket/ws-node | unclean close | the peer ends the TCP connection with no close frame": "F0044",
  "partysocket/ws-node | close() before the inner socket exists | close() in the first tick after the constructor": "F0045",
  "partysocket/ws-node | close() before the inner socket exists | close() while the URL provider is pending": "F0045",
  "partysocket/ws-node | close() before the inner socket exists | close() in the wait before the next connection": "F0045",
  "partysocket/ws-node | close() while connecting | close() while the inner socket connects": "F0267",
  "partysocket/ws-browser | empty reason | close(1000) after the open, with no reason": "F0037",
  "partysocket/ws-browser | unclean close | the peer ends the TCP connection with no close frame": "F0037",
  "partysocket/ws-react-native | empty reason | close(1000) after the open, with no reason": "F0044",
  "partysocket/ws-react-native | unclean close | the peer ends the TCP connection with no close frame": "F0044",
  "sockjs-client/close-events | empty reason | close(1000) after the open on xhr-streaming, with no reason": "F0268",
  "sockjs-client/close-events | empty reason | close() after the open on xhr-streaming, with no code": "F0268",
  "sockjs-client/close-events | close() while connecting | close() while /info is pending": "F0094",
  "sockjs-client/close-events | close() while connecting | close() while xhr-streaming waits for its open frame": "F0094",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
