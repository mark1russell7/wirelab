/**
 * The scenarios of C008 for `@supabase/realtime-js`. The Phoenix peer joins the channel, sends one frame, and then a
 * valid broadcast. The client settles when the channel gets the valid broadcast: the frame before it did not stop the
 * client.
 */
import { RealtimeClient } from "@supabase/realtime-js";
import type { RawData } from "ws";
import { settleWithin, startWsPeer } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The topic of the channel `room`. */
const TOPIC = "realtime:room";

/** This function gives a binary user broadcast (kind 4) with a JSON payload, in the format of the serializer of the client. */
function userBroadcast(kind: number, event: string, payload: unknown): Buffer {
  const topic = Buffer.from(TOPIC);
  const name = Buffer.from(event);
  const body = Buffer.from(JSON.stringify(payload));
  return Buffer.concat([Buffer.from([kind, topic.length, name.length, 0, 1]), topic, name, body]);
}

/** The text frame of a valid broadcast with the event `ok`. */
const VALID_BROADCAST = JSON.stringify([null, null, TOPIC, "broadcast", { type: "broadcast", event: "ok", payload: { n: 1 } }]);

/**
 * This function starts the peer and the client. After the join, the peer sends `frame`, and then the valid broadcast. The
 * outcome is the event of the first broadcast that the channel gets.
 */
async function joinThenSend(frame: string | Buffer): Promise<EscapeOutcome> {
  const port = await startWsPeer((socket) => {
    socket.on("message", (data: RawData, isBinary) => {
      if (isBinary) return;
      const [joinRef, ref, topic, event] = JSON.parse(String(data)) as readonly [string | null, string | null, string, string];
      if (event !== "phx_join") return;
      socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]));
      socket.send(frame, { binary: typeof frame !== "string" });
      socket.send(VALID_BROADCAST);
    });
  });
  const client = new RealtimeClient(`ws://127.0.0.1:${String(port)}/realtime/v1`, { params: { apikey: "anon" }, logger: () => undefined });
  return settleWithin(3_000, (settle) => {
    client
      .channel("room")
      .on("broadcast", { event: "*" }, (message: { readonly event: string }) => settle(`the channel got the broadcast ${message.event}`))
      .subscribe();
  });
}

/** The scenarios of the target `realtime-js/socket`. */
export const scenarios: EscapeScenarios = {
  "binary-kind-4": () => joinThenSend(userBroadcast(4, "first", { n: 0 })),
  "binary-kind-unknown": () => joinThenSend(userBroadcast(9, "first", { n: 0 })),
  "text-not-json": () => joinThenSend("this is not JSON"),
};
