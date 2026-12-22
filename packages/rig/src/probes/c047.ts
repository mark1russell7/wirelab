/**
 * The probe of the class C047. One client gives different results on different transports or code paths for the same
 * call. Each case makes one call on one path, and a peer records what it gets. A correct client gives the result of the
 * reference path on each path.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C047";

/** The oracle of C047 is `exactValue` of `values.ts`: each path gives the result of the reference path. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. On the socket, `@supabase/realtime-js` sends a view
 * of an `ArrayBuffer` as JSON (F0021). At QoS 2, `mqtt` 5.16.1 emits the empty topic of a Topic Alias (F0114). After a
 * fallback to LongPoll, a socket of `phoenix` 1.8.17 keeps its custom encoder (F0207). A stream of `@grpc/grpc-js` 1.14.7
 * with compressed messages and an error status gives only its first message (F0255).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "realtime-js/broadcast-transports | binary payload | websocket vs http | a Uint8Array with send() on a joined channel": "F0021",
  "realtime-js/broadcast-transports | binary payload | websocket vs http | a Buffer with send() on a joined channel": "F0021",
  "mqtt/topic-alias-qos | topic alias | QoS 0/1 vs QoS 2 | Topic Alias 1, then an empty topic with the alias, at QoS 2": "F0114",
  "phoenix/long-poll-serializer | custom serializer | websocket vs long poll fallback | a WebSocket socket with a custom encoder that falls back after the peer refuses the upgrade":
    "F0207",
  "phoenix/long-poll-serializer | custom serializer | websocket vs long poll fallback | a WebSocket socket with a custom encoder whose session remembers the fallback":
    "F0207",
  "grpc-js/message-encodings | messages before the status | identity vs compressed | 3 messages with the encoding gzip and the status Aborted": "F0255",
  "grpc-js/message-encodings | messages before the status | identity vs compressed | 3 messages with the encoding deflate and the status Aborted": "F0255",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
