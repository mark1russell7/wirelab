/**
 * The scenarios of C004 for `partysocket/ws`. The client closes after an open, or after the error of a refused
 * upgrade. A refused upgrade starts the backoff timer of the reconnect.
 */
import WebSocket from "partysocket/ws";
import { openWsPeer, settleWithin } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The delay of the reconnect in ms. A timer that stays after `close()` keeps the worker alive this long. */
const DELAY_MS = 4_000;

/** This function starts a peer that accepts or refuses the upgrade, closes the client at its first `open` or `error` event, and closes the peer. */
async function closeAfter(accept: boolean): Promise<EscapeOutcome> {
  const peer = await openWsPeer(() => undefined, accept);
  const client = new WebSocket(`ws://127.0.0.1:${String(peer.port)}/`, undefined, { minReconnectionDelay: DELAY_MS, maxReconnectionDelay: DELAY_MS });
  const outcome = await settleWithin(3_000, (settle) => {
    client.addEventListener("open", () => settle("open event, then close()"));
    client.addEventListener("error", () => settle("error event, then close()"));
  });
  client.close();
  await peer.close();
  return outcome;
}

/** The scenarios of the target `partysocket/backoff`. */
export const scenarios: EscapeScenarios = {
  "close-after-open": () => closeAfter(true),
  "close-after-refused-upgrade": () => closeAfter(false),
};
