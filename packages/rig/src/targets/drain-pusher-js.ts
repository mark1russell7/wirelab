/**
 * The scenarios of C004 for `pusher-js`. The client disconnects after a connection, or while it waits to reconnect
 * after a close with a backoff code (4100).
 */
import pusherModule from "pusher-js";
import { openWsPeer, settleWithin } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The class `Pusher`. The CommonJS build gives it as the default export. */
const Pusher = pusherModule as unknown as typeof pusherModule.default;

/** This function gives the frame `pusher:connection_established` of the connection `n`. */
const established = (n: number): string => JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: `${String(n)}.1`, activity_timeout: 120 }) });

/**
 * This function connects a client. With `backoff`, the peer closes the first connection with the code 4100, and the
 * client disconnects while it waits to reconnect. Without `backoff`, the client disconnects when it is connected.
 */
async function disconnect(backoff: boolean): Promise<EscapeOutcome> {
  let connections = 0;
  const peer = await openWsPeer((socket) => {
    connections += 1;
    socket.send(established(connections));
    if (backoff && connections === 1) setTimeout(() => socket.close(4100, "Over capacity"), 100);
  });
  const client = new Pusher("app-key", { cluster: "mt1", wsHost: "127.0.0.1", wsPort: peer.port, forceTLS: false, enabledTransports: ["ws"], enableStats: false });
  const outcome = await settleWithin(3_000, (settle) => {
    if (backoff) client.connection.bind("connecting_in", () => settle("connecting_in event, then disconnect()"));
    else client.connection.bind("connected", () => settle("connected, then disconnect()"));
  });
  client.disconnect();
  await peer.close();
  return outcome;
}

/** The scenarios of the target `pusher-js/reconnect`. */
export const scenarios: EscapeScenarios = {
  "disconnect-when-connected": () => disconnect(false),
  "disconnect-in-backoff": () => disconnect(true),
};
