/**
 * The probe of the class C011. An event or a timer of an old connection acts on the new connection. Each case ends the
 * first connection of a client, opens a second one, and gives the state of the second connection after the late event.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C011";

/** The oracle of C011 is `exactValue` of `values.ts`: a late event of the old connection changes nothing on the new one. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The `onerror` handler of `rxjs` 7.8.2 does not check
 * the current socket (F0001). `connect()` of `pusher-js` 8.6.0 does not clear the retry timer (F0079). The message
 * buffer of `@microsoft/signalr` 11.0.0 does not clear its Ack timer on a stop (F0110). `sockjs-client` 1.6.1 does not clear
 * the timer of a failed transport (F0096). The provider of `aws-amplify` 6.22.2 keeps the handlers of a WebSocket whose
 * ack timed out (F0217).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "rxjs/websocket-resubscribe | error event | unsubscribe and subscribe while connecting": "F0001",
  "pusher-js/retry-timer | retry timer | connect() during the retry wait": "F0079",
  "@microsoft/signalr/ack-timer | ack timer | stop() and start() before the Ack timer": "F0110",
  "sockjs-client/fallback-timer | transport timeout | the websocket transport fails after 1 s": "F0096",
  "aws-amplify/realtime-retry | close event | the peer closes the timed-out WebSocket after the retry connects": "F0217",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}

/**
 * The outcome of each known fail at the rung `container`. A known fail with a different outcome fails the gate. The
 * arm of the rung `kind` takes the outcomes of its targets from this table, with one exception of its own.
 */
export const CONTAINER_OUTCOMES: Readonly<Record<string, string>> = {
  "rxjs/websocket-resubscribe | error event | unsubscribe and subscribe while connecting": 'value ["values none","complete"]',
  "pusher-js/retry-timer | retry timer | connect() during the retry wait": 'value ["sockets 3","socket 2 closed"]',
  "@microsoft/signalr/ack-timer | ack timer | stop() and start() before the Ack timer": 'value ["acks on the new socket 1"]',
};
