/**
 * The scenarios of C007 for `@supabase/realtime-js`. The peer accepts the WebSocket and does not answer the join. The
 * pushes of the channel wait in its buffer, and the buffer keeps 100 pushes.
 */
import { RealtimeClient } from "@supabase/realtime-js";
import { openWsPeer, settleWithin } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The timeout in ms of each push. The timeout of the client is longer, so the join does not time out first. */
const PUSH_TIMEOUT_MS = 500;

/** The limit in ms of the push. */
const LIMIT_MS = 3_000;

/** The number of pushes. The buffer keeps 100, so the first push drops. */
const PUSHES = 101;

/** This function sends 101 presence pushes before the join, and gives the outcome of the push `which`. */
async function overflow(which: "first" | "last"): Promise<EscapeOutcome> {
  const peer = await openWsPeer(() => undefined);
  const client = new RealtimeClient(`ws://127.0.0.1:${String(peer.port)}/realtime/v1`, { params: { apikey: "anon" }, timeout: 5_000, logger: () => undefined });
  const channel = client.channel("room");
  channel.subscribe();
  const sends = Array.from({ length: PUSHES }, (_, n) => channel.send({ type: "presence", event: "track", payload: { n } }, { timeout: PUSH_TIMEOUT_MS }));
  const push = which === "first" ? sends[0] : sends[PUSHES - 1];
  const outcome = await settleWithin(LIMIT_MS, (settle) => {
    void push?.then((result) => settle(`resolved with ${String(result)}`));
  });
  await client.disconnect();
  await peer.close();
  return outcome;
}

/** The scenarios of the target `realtime-js/push-buffer`. */
export const scenarios: EscapeScenarios = {
  "overflow-last-push": () => overflow("last"),
  "overflow-first-push": () => overflow("first"),
};
