/**
 * The lifecycle target of `@connectrpc/connect-node`: the HTTP/2 connection of one `Http2SessionManager`. The peer is a
 * server of `node:http2`. Each open HTTP/2 session on the peer is one session. The state is the function `state()` of the
 * manager. The check of a session is a PING that goes out before a request, after a pause longer than `pingIntervalMs`.
 */
import { Http2SessionManager } from "@connectrpc/connect-node";
import { delayFor, withH2Peer, type H2Peer } from "./h2-peer.ts";
import { heldPeer, openOrClean, untilOpen } from "./held-peer.ts";
import type { LifecycleCell, LifecycleDriver, LifecycleObservation, LifecycleState, LifecycleTarget } from "./target.ts";

/** The time in ms with no byte after which the manager checks its session before a request. */
const PING_INTERVAL_MS = 20;

/** The time in ms for the manager and the peer to settle after the call. */
const SETTLE_MS = 300;

const WAITS = "abort() while a request waits for its reply";
const CONNECTS = "abort() while the manager connects for a request";
const CHECKS = "abort() while the manager checks its session with a PING before a request";

/** This function gives the state of the model for the state of `manager`. */
function stateOf(manager: Http2SessionManager): LifecycleState {
  const state = manager.state();
  return state === "connecting" ? "connecting" : state === "closed" || state === "error" ? "closed" : "open";
}

/** This function gives the observation of `manager` and its peer. */
const observationOf = (manager: Http2SessionManager, peer: H2Peer): LifecycleObservation => ({ state: stateOf(manager), peerSessions: peer.sessions.size });

/** This function starts a request. The observation has no result of the request, thus an error of the request is not an error of the cell. */
function send(manager: Http2SessionManager, path: string): Promise<void> {
  return manager.request("GET", path, {}, {}).then(
    (stream) => {
      stream.on("error", () => undefined);
      stream.resume();
    },
    () => undefined,
  );
}

/** This function puts the manager in the phase of `cell`, and gives the state that the manager must have at the call. */
async function reach(cell: LifecycleCell, manager: Http2SessionManager): Promise<string> {
  if (cell.detail === CONNECTS) {
    void send(manager, "/silent");
    return "connecting";
  }
  if (cell.detail === WAITS) {
    await send(manager, "/silent");
    return "open";
  }
  await send(manager, "/echo");
  await delayFor(PING_INTERVAL_MS * 5);
  void send(manager, "/echo");
  return "verifying";
}

/** This function starts one cell. A manager in a different state at the call is an error of the setup. */
const runCell = (cell: LifecycleCell): Promise<LifecycleObservation> =>
  withH2Peer(async (peer) => {
    const manager = new Http2SessionManager(peer.url, cell.detail === CHECKS ? { pingIntervalMs: PING_INTERVAL_MS } : {});
    try {
      const state = await reach(cell, manager);
      if (manager.state() !== state) throw new Error(`The manager is in the state ${manager.state()}, and the cell needs ${state}.`);
      manager.abort();
      await delayFor(SETTLE_MS);
      return observationOf(manager, peer);
    } finally {
      manager.abort();
    }
  });

/** This function opens a manager with a request that waits for its reply, and gives its driver. */
async function openDriver(): Promise<LifecycleDriver> {
  const { peer, release } = await heldPeer<H2Peer>((use) => withH2Peer(use));
  const manager = new Http2SessionManager(peer.url);
  const dispose = async (): Promise<void> => {
    manager.abort();
    await release();
  };
  void send(manager, "/silent");
  await openOrClean(() => untilOpen(() => stateOf(manager) === "open" && peer.sessions.size === 1, 3_000, "The session"), dispose);
  return { call: () => manager.abort(), observe: () => observationOf(manager, peer), dispose };
}

/** The lifecycle target of `@connectrpc/connect-node`. F0277 is the known instance. */
export const connectNodeLifecycleTarget: LifecycleTarget = {
  id: "connect-node/session",
  package: "@connectrpc/connect-node",
  version: "2.3.0",
  cells: [
    { call: "abort", phase: "open", control: true, detail: WAITS },
    { call: "abort", phase: "connecting", control: true, detail: CONNECTS },
    { call: "abort", phase: "open", detail: CHECKS },
  ],
  run: runCell,
  sequence: { calls: ["abort"], detail: "abort() of a manager with a request that waits for its reply", open: openDriver },
};
