/**
 * The scenarios of C008 for `partysocket/ws`. The URL provider of the client rejects. The documented outcome is an
 * `error` event of the client.
 */
import WebSocket from "partysocket/ws";
import { settleWithin } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** This function makes a client whose URL provider rejects with `reason`, and gives its first `error` event. */
function rejectedProvider(reason: unknown): Promise<EscapeOutcome> {
  const client = new WebSocket(() => Promise.reject(reason as Error), undefined, { minReconnectionDelay: 50, maxReconnectionDelay: 50, maxRetries: 2 });
  return settleWithin(2_000, (settle) => {
    client.addEventListener("error", (event) => {
      settle(`error event: ${event.message}`);
      client.close();
    });
  });
}

/** The scenarios of the target `partysocket/url-provider`. */
export const scenarios: EscapeScenarios = {
  "provider-rejects-error": () => rejectedProvider(new Error("no URL")),
  "provider-rejects-undefined": () => rejectedProvider(undefined),
  "provider-rejects-null": () => rejectedProvider(null),
};
