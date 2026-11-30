/**
 * The lifecycle target of `@supabase/realtime-js`. The peer accepts each WebSocket, and each open WebSocket is one
 * session. F0016 is the known instance.
 */
import { setTimeout as delay } from "node:timers/promises";
import { RealtimeClient } from "@supabase/realtime-js";
import type { WebSocket } from "ws";
import { openWsPeer } from "./escape-peer.ts";
import { openOrClean, untilOpen } from "./held-peer.ts";
import type { LifecycleCell, LifecycleObservation, LifecycleState, LifecycleTarget } from "./target.ts";

/** The state of a client: open, connecting while it connects, and closed after that. */
const stateOf = (client: RealtimeClient): LifecycleState => (client.isConnected() ? "open" : client.isConnecting() ? "connecting" : "closed");

/** This function waits until `client` is connected, or for `ms` milliseconds. */
async function connected(client: RealtimeClient, ms: number): Promise<void> {
  for (let waited = 0; waited < ms && !client.isConnected(); waited += 20) await delay(20);
}

/** The cells of the target. */
const CELLS: readonly LifecycleCell[] = [
  { call: "connect", phase: "after-close", control: true, detail: "connect() after disconnect() resolves" },
  { call: "connect", phase: "closing", detail: "connect() while disconnect() closes the socket" },
];

/** The lifecycle target of `@supabase/realtime-js`. */
export const realtimeLifecycleTarget: LifecycleTarget = {
  id: "realtime-js/client",
  package: "@supabase/realtime-js",
  version: "2.119.2",
  cells: CELLS,
  run: async (cell): Promise<LifecycleObservation> => {
    const live = new Set<WebSocket>();
    const peer = await openWsPeer((socket) => {
      live.add(socket);
      socket.on("close", () => live.delete(socket));
    });
    const client = new RealtimeClient(`ws://127.0.0.1:${String(peer.port)}/realtime/v1`, { params: { apikey: "anon" }, logger: () => undefined });
    try {
      client.connect();
      await connected(client, 2_000);
      if (cell.phase === "closing") {
        // The close of the WebSocket starts at once, so the socket is in the state closing at the call.
        void client.disconnect();
        client.connect();
      } else {
        await client.disconnect();
        client.connect();
      }
      await delay(700);
      return { state: stateOf(client), peerSessions: live.size };
    } finally {
      await Promise.race([client.disconnect(), delay(500)]);
      await peer.close();
    }
  },
  sequence: {
    calls: ["connect", "close"],
    detail: "connect() and disconnect() of a RealtimeClient, with no wait for the promise of disconnect()",
    open: async () => {
      const live = new Set<WebSocket>();
      const peer = await openWsPeer((socket) => {
        live.add(socket);
        socket.on("close", () => live.delete(socket));
      });
      const client = new RealtimeClient(`ws://127.0.0.1:${String(peer.port)}/realtime/v1`, { params: { apikey: "anon" }, logger: () => undefined });
      const dispose = async (): Promise<void> => {
        await Promise.race([client.disconnect(), delay(500)]);
        await peer.close();
      };
      client.connect();
      await openOrClean(() => untilOpen(() => client.isConnected(), 2_000, "The RealtimeClient"), dispose);
      return {
        call: (call) => void (call === "connect" ? client.connect() : client.disconnect()),
        observe: () => ({ state: stateOf(client), peerSessions: live.size }),
        dispose,
      };
    },
  },
};
