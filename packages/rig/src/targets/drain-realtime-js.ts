/**
 * The scenarios of C004 for `@supabase/realtime-js`. One group connects and then disconnects. The other group sends
 * a broadcast over HTTP with `httpSend`, and the fetch of the client resolves or rejects.
 */
import { RealtimeClient } from "@supabase/realtime-js";
import { openWsPeer } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";
import { until } from "./until.ts";

/** The timeout of the client in ms. A timer that stays after the trigger keeps the worker alive this long. */
const TIMEOUT_MS = 5_000;

/** This function connects a client to a peer, waits for the open socket, and then disconnects the client. */
async function connectThenDisconnect(): Promise<EscapeOutcome> {
  const peer = await openWsPeer(() => undefined);
  const client = new RealtimeClient(`ws://${peer.authority}/realtime/v1`, { params: { apikey: "anon" }, timeout: TIMEOUT_MS, logger: () => undefined });
  client.connect();
  try {
    await until("the connection of the RealtimeClient", () => client.isConnected(), 3_000, 20);
  } catch (error) {
    await client.disconnect();
    await peer.close();
    throw error;
  }
  const result = await client.disconnect();
  await peer.close();
  return { settled: result === "ok", outcome: `disconnect() resolved with ${String(result)}` };
}

/**
 * This function sends a broadcast with `httpSend`. The fetch of the client gives `reply`. The client does not connect. The
 * scenario does not remove the channel, because a removal starts a disconnect, and the timer of the disconnect is F0015.
 */
async function httpSend(reply: () => Promise<Response>): Promise<EscapeOutcome> {
  const client = new RealtimeClient("ws://127.0.0.1:9/realtime/v1", { params: { apikey: "anon" }, timeout: TIMEOUT_MS, fetch: reply, logger: () => undefined });
  try {
    const result = await client.channel("room").httpSend("ping", { n: 1 });
    return { settled: true, outcome: `httpSend resolved with success ${String(result.success)}` };
  } catch (error) {
    return { settled: true, outcome: `httpSend rejected: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The scenarios of the target `realtime-js/timers`. */
export const scenarios: EscapeScenarios = {
  "disconnect-after-open": connectThenDisconnect,
  "http-send-accepted": () => httpSend(() => Promise.resolve(new Response(null, { status: 202 }))),
  "http-send-fetch-rejects": () => httpSend(() => Promise.reject(new TypeError("fetch failed"))),
};
