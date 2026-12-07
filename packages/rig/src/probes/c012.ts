/**
 * The probe of the class C012. The state that a client carries over a reconnect is wrong. Each case makes one operation,
 * ends the connection, and gives the operations that the client sends on the new connection.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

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

/** This function gives the line of each known fail of `targets`, in the order of the cases. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}

/**
 * The outcome of each known fail at the rung `container`. A known fail with a different outcome fails the gate. The
 * arm of the rung `kind` takes the outcomes of its targets from this table: a deletion of a pod does not change them.
 */
export const CONTAINER_OUTCOMES: Readonly<Record<string, string>> = {
  "rxjs/websocket-multiplex | unsubscribe | two streams, a connection loss, then retry()": 'value ["sub a","unsub b","sub b"]',
  "rxjs/websocket-buffer | buffered send | the first attempt fails, then retry()": 'value ["none"]',
  "pusher-js/resubscribe | unsubscribe | unsubscribe() of a pending subscription": 'value ["subscribe rig"]',
  "mqtt/resend-flags | publish QoS 1/2 | QoS 1 with no PUBACK, Session Present 1": 'value ["publish t qos 1 dup 0"]',
  "mqtt/resend-flags | publish QoS 1/2 | QoS 2 with no PUBREC, Session Present 1": 'value ["publish t qos 2 dup 0"]',
  "mqtt/session-state | publish QoS 1/2 | QoS 1 with no PUBACK, Clean Start 1": 'value ["publish t qos 1 dup 0"]',
  "mqtt/session-state | publish QoS 1/2 | QoS 1 with no PUBACK, Session Present 0": 'value ["publish t qos 1 dup 0"]',
  "@microsoft/signalr/failed-resume | buffered send | the new connection has no stateful reconnect": 'value ["invocations to the server 0","invocations to the client 0"]',
};
