/**
 * The probe of the class C012. The state that a client carries over a reconnect is wrong. Each case makes one operation,
 * ends the connection, and gives the operations that the client sends on the new connection.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C012";

/** The oracle of C012 is `exactValue` of `values.ts`: the new connection gets exactly the live operations of the model. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. The teardown of a `multiplex` stream of `rxjs` 7.8.2
 * sends its `unsubMsg` into the buffer of the next socket (F0010). A failed connection try of `rxjs` drops the buffer of values
 * (F0009). `pusher-js` 8.6.0 subscribes again to a cancelled pending subscription (F0074). `mqtt` 5.16.1 sends a resend
 * with DUP 0 (F0085), and sends the PUBLISH of an old session in a new session (F0086). The message buffer of
 * `@microsoft/signalr` 11.0.0 stays in its reconnect mode after a failed stateful reconnect (F0102).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "rxjs/websocket-multiplex | unsubscribe | two streams, a connection loss, then retry()": "F0010",
  "rxjs/websocket-buffer | buffered send | the first attempt fails, then retry()": "F0009",
  "pusher-js/resubscribe | unsubscribe | unsubscribe() of a pending subscription": "F0074",
  "mqtt/resend-flags | publish QoS 1/2 | QoS 1 with no PUBACK, Session Present 1": "F0085",
  "mqtt/resend-flags | publish QoS 1/2 | QoS 2 with no PUBREC, Session Present 1": "F0085",
  "mqtt/session-state | publish QoS 1/2 | QoS 1 with no PUBACK, Clean Start 1": "F0086",
  "mqtt/session-state | publish QoS 1/2 | QoS 1 with no PUBACK, Session Present 0": "F0086",
  "@microsoft/signalr/failed-resume | buffered send | the new connection has no stateful reconnect": "F0102",
};
