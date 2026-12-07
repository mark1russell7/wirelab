/**
 * The probe of the class C031. A client or a server matches a reply to the wrong request. Each case gives a set of
 * requests and a peer that answers them. In a bad case, one reply is missing, has the id null or comes in an odd place.
 * A correct side still gives each other request its own reply.
 */
import type { ValueTarget } from "../targets/target.ts";
import { exactValue, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C031";

/** The oracle of C031 is `exactValue` of `values.ts`: each request gets its own reply, as from a correct side. */
export { exactValue };

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, exactValue);
}

/**
 * The finding of each case that fails on the versions of the rig. `mqtt` 5.16.1 gives a new PUBLISH the id of a PUBLISH
 * with no PUBACK (F0087). `viem` 2.58.0 moves the replies of a batch after a reply with the id null (F0150). The server
 * of `graphql-ws` 6.4.3 sends the result of a completed operation for a new operation with its id (F0204). With stateful
 * reconnect, `@microsoft/signalr` 11.0.0 does not count a message in the frame of the handshake (F0103).
 */
export const KNOWN: Readonly<Record<string, string>> = {
  "mqtt/packet-identifiers | reply missing | one PUBACK held, then 65534 ids taken and a new QoS 1 PUBLISH": "F0087",
  "viem@2.58.0/http-batch | reply with id null | 3 | 3 balances, the reply of address 3 with the id null": "F0150",
  "viem@2.58.0/http-batch | reply with id null | 10 | 10 balances, the reply of address 5 with the id null": "F0150",
  "graphql-ws/reused-id | id reused after completion | the id 1 reused after the complete of the client, while the first operation runs": "F0204",
  "@microsoft/signalr/handshake-frame | message in the handshake frame | the first message in the frame of the handshake response, then a stateful reconnect":
    "F0103",
};

/** This function gives the line of each known fail of `targets`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(targets: readonly ValueTarget[]): string[] {
  return valueLines(targets).filter((line) => KNOWN[line] !== undefined);
}
