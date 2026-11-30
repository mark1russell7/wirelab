/**
 * The scenarios of C004 for `@stomp/stompjs`. The peer accepts the WebSocket and does not answer `CONNECT`. The client
 * deactivates while it waits for `CONNECTED`.
 */
import { Client } from "@stomp/stompjs";
import { WebSocket } from "ws";
import { openWsPeer } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/**
 * This function activates a client with the option `connectionTimeout` in ms, waits until the peer gets `CONNECT`,
 * and then deactivates the client. The value 0 turns the timer off.
 */
async function deactivateWhileConnecting(connectionTimeout: number): Promise<EscapeOutcome> {
  let connect: () => void = () => undefined;
  const sent = new Promise<void>((resolve) => (connect = resolve));
  const peer = await openWsPeer((socket) => {
    socket.on("message", (raw: Buffer) => {
      if (raw.toString().startsWith("CONNECT")) connect();
    });
  });
  const url = `ws://127.0.0.1:${String(peer.port)}`;
  const client = new Client({ webSocketFactory: () => new WebSocket(url, ["v12.stomp"]), connectionTimeout, reconnectDelay: 0, heartbeatIncoming: 0, heartbeatOutgoing: 0 });
  client.activate();
  // The scenario clears its own limit. A timer of the scenario that stays changes the result of the drain.
  let limit: NodeJS.Timeout | undefined;
  await Promise.race([sent, new Promise((resolve) => (limit = setTimeout(resolve, 3_000)))]);
  clearTimeout(limit);
  await client.deactivate({ force: true });
  await peer.close();
  return { settled: true, outcome: "deactivate() resolved before CONNECTED" };
}

/** The scenarios of the target `stompjs/connect`. */
export const scenarios: EscapeScenarios = {
  "deactivate-no-connection-timeout": () => deactivateWhileConnecting(0),
  "deactivate-with-connection-timeout": () => deactivateWhileConnecting(5_000),
};
