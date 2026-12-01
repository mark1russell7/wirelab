/**
 * The scenarios of C004 for `@stomp/stompjs`. In the connect scenarios, the peer does not answer `CONNECT`, and the
 * client deactivates while it waits for `CONNECTED`. In the heartbeat scenarios, the peer stops its heartbeats after
 * `CONNECTED`, and the scenario counts the calls of `onHeartbeatLost`.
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

/** The heartbeat period in ms of the peer and of the client. */
const BEAT_MS = 100;

/** The time in ms in which the scenario counts the runs of `onHeartbeatLost` after its first run. */
const COUNT_MS = 1_200;

/**
 * This function connects a client with a heartbeat check, and the peer sends no heartbeat after `CONNECTED`. With
 * `reads` false, the peer also stops to read, as a dead link does. Then the close handshake of the client does not
 * end, and the socket stays open. The scenario gives each call of `onHeartbeatLost` after the first as a late run.
 */
async function heartbeatLost(reads: boolean): Promise<EscapeOutcome> {
  const peer = await openWsPeer((socket, request) => {
    socket.on("message", (raw: Buffer) => {
      if (!raw.toString().startsWith("CONNECT")) return;
      socket.send(`CONNECTED\nversion:1.2\nheart-beat:${String(BEAT_MS)},0\n\n\0`);
      if (!reads) request.socket.pause();
    });
  });
  const url = `ws://127.0.0.1:${String(peer.port)}`;
  let lost = 0;
  let first: () => void = () => undefined;
  const lostOnce = new Promise<void>((resolve) => (first = resolve));
  const client = new Client({
    webSocketFactory: () => new WebSocket(url, ["v12.stomp"]),
    reconnectDelay: 0,
    heartbeatIncoming: BEAT_MS,
    heartbeatOutgoing: 0,
    onHeartbeatLost: () => {
      lost += 1;
      first();
    },
  });
  client.activate();
  // The scenario clears its own timers. A timer of the scenario that stays changes the result of the drain.
  let limit: NodeJS.Timeout | undefined;
  const settled = await Promise.race([lostOnce.then(() => true), new Promise<boolean>((resolve) => (limit = setTimeout(() => resolve(false), 3_000)))]);
  clearTimeout(limit);
  if (settled) await new Promise<void>((resolve) => setTimeout(resolve, COUNT_MS));
  const calls = lost;
  await client.deactivate({ force: true });
  await peer.close();
  if (!settled) return { settled: false, outcome: "no call of onHeartbeatLost in 3000 ms" };
  return { settled: true, outcome: `${String(calls)} calls of onHeartbeatLost in ${String(COUNT_MS)} ms`, lateCallbacks: calls - 1 };
}

/** The scenarios of the targets `stompjs/connect` and `stompjs/heartbeat`. */
export const scenarios: EscapeScenarios = {
  "deactivate-no-connection-timeout": () => deactivateWhileConnecting(0),
  "deactivate-with-connection-timeout": () => deactivateWhileConnecting(5_000),
  "heartbeat-lost-peer-reads": () => heartbeatLost(true),
  "heartbeat-lost-peer-stops-reading": () => heartbeatLost(false),
};
