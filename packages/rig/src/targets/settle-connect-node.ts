/**
 * The scenarios of C007 for `@connectrpc/connect-node`. The peer is a server of `node:http2` that answers each request.
 * An `Http2SessionManager` opens the connection of a request. The app starts a request and stops its connect with
 * `abort()`. Then it starts a second request, in the same task or in a later task. The second request must settle.
 */
import { Http2SessionManager } from "@connectrpc/connect-node";
import { delayFor, withH2Peer } from "./h2-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The limit in ms of the second request. */
const LIMIT_MS = 2_000;

/** This function starts a request, stops its connect, waits `pauseMs`, and gives the outcome of a second request. No value of `pauseMs` is the same task. */
function requestAfterAbort(pauseMs?: number): Promise<EscapeOutcome> {
  return withH2Peer(async (peer) => {
    const manager = new Http2SessionManager(peer.url);
    const request = (): Promise<string> =>
      manager.request("GET", "/echo", {}, {}).then(
        (stream) => {
          stream.on("error", () => undefined);
          stream.resume();
          return "resolved a stream";
        },
        (error: unknown) => `rejected ${String(error)}`,
      );
    void request();
    manager.abort();
    if (pauseMs !== undefined) await delayFor(pauseMs);
    const second = await Promise.race([request(), delayFor(LIMIT_MS)]);
    manager.abort();
    return second === undefined ? { settled: false, outcome: `no outcome in ${String(LIMIT_MS)} ms` } : { settled: true, outcome: second };
  });
}

/** The scenarios of the target `connect-node/session`. */
export const scenarios: EscapeScenarios = {
  "request-after-abort": () => requestAfterAbort(100),
  "request-in-task-of-abort": () => requestAfterAbort(),
};
