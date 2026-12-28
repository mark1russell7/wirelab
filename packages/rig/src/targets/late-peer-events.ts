/**
 * The targets of C011 that need more than one WebSocket in memory. `sockjs-client` changes from one transport to
 * another, so its peer is the scripted SockJS server. The real-time provider of `@aws-amplify/api-graphql` waits 15 s for
 * an ack. Its peer is a small AppSync server, and its client is in a worker with its own WebSocket class.
 *
 * Each target reuses the peer of a probe that was there before: the fallback scenario of C004 and the worker of C013.
 */
import { outcomeOf } from "../outcome.ts";
import { scenarios } from "./drain-sockjs-client.ts";
import { runCellInWorker } from "./lifecycle-worker.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of a fallback case, in milliseconds. The timeout of each transport is 2 s, and a case has two transports. */
const FALLBACK_LIMIT_MS = 8_000;

/** The time limit of a case of the provider, in milliseconds. A case waits 15 s for the ack, and then for the retry. */
const AMPLIFY_LIMIT_MS = 40_000;

/** This function gives the last outcome of the fallback scenario `name`, with no time in it. */
async function fallback(name: string): Promise<readonly string[]> {
  const scenario = scenarios[name];
  if (scenario === undefined) throw new Error(`The module has no scenario "${name}".`);
  const { outcome } = await scenario();
  return [outcome.replace(/ at \d+ ms$/, "")];
}

/** The outcome of a fallback when only the timer of the second transport can stop the second transport. */
const FALLBACK_OPENS = ["open event on xhr-polling"];

/**
 * The target `sockjs-client/fallback-timer`. A new transport puts its timer in the place of the old timer, and the timer
 * of a failed transport stays. When the WebSocket fails after 1 s, its timer stops `xhr-polling` before the open frame. When it
 * fails at once, the two timers end at the same time, after the open frame.
 */
export const sockjsFallbackTimerTarget: ValueTarget = {
  id: "sockjs-client/fallback-timer",
  package: "sockjs-client",
  version: "1.6.1",
  cases: [
    {
      dims: { late: "transport timeout" },
      detail: "transport timeout | the websocket transport fails at once",
      control: true,
      expected: FALLBACK_OPENS,
      run: () => outcomeOf(() => fallback("fallback-after-websocket-fails-at-once"), FALLBACK_LIMIT_MS),
    },
    {
      dims: { late: "transport timeout", trigger: "fast transport failure" },
      detail: "transport timeout | the websocket transport fails after 1 s",
      expected: FALLBACK_OPENS,
      run: () => outcomeOf(() => fallback("fallback-after-websocket-fails-late"), FALLBACK_LIMIT_MS),
    },
  ],
};

/** The module of the worker of the provider. */
const AMPLIFY_MODULE = new URL("../workers/lifecycle-amplify.ts", import.meta.url).href;

/** This function starts the cell `name` of the provider. It gives how many times the reported state changes, and the live sessions. */
async function lateClose(name: string): Promise<readonly string[]> {
  const { reported, peerSessions } = await runCellInWorker(AMPLIFY_MODULE, name, AMPLIFY_LIMIT_MS);
  if (reported === undefined) throw new Error(`The cell "${name}" gives no reported states.`);
  return [`state changes ${String(reported.length - 1)}`, `sessions ${String(peerSessions)}`];
}

/** The outcome when the end of an old WebSocket changes nothing on the new one. */
const NO_CHANGE = ["state changes 0", "sessions 1"];

/** This function gives the late close case on a release of the provider: the first WebSocket gets no ack in 15 s. */
function lateCloseCase(name: string): ValueCase {
  return {
    dims: { late: "close event", trigger: "ack timeout and retry" },
    detail: "close event | the peer closes the timed-out WebSocket after the retry connects",
    expected: NO_CHANGE,
    run: () => outcomeOf(() => lateClose(name), AMPLIFY_LIMIT_MS),
  };
}

/**
 * The target `aws-amplify/realtime-retry`. After the ack timeout, the provider of `aws-amplify` 6.22.2 opens a new
 * WebSocket and does not close the first one. The late `close` event of the first WebSocket changes the reported state.
 */
export const amplifyRetryTarget: ValueTarget = {
  id: "aws-amplify/realtime-retry",
  package: "@aws-amplify/api-graphql",
  version: "4.10.2",
  cases: [
    {
      dims: { late: "close event" },
      detail: "close event | the peer closes the WebSocket in use, and the provider connects again",
      control: true,
      expected: NO_CHANGE,
      run: () => outcomeOf(() => lateClose("base-close-in-use"), AMPLIFY_LIMIT_MS),
    },
    lateCloseCase("base-close-late"),
  ],
};

/**
 * The late close case on `aws-amplify` 6.22.3, the first release with the fix of F0217. The case passes there. Thus the
 * fail of `amplifyRetryTarget` comes from the fault, not from the peer.
 */
export const amplifyFixedRetryTarget: ValueTarget = {
  id: "aws-amplify-4.10.3/realtime-retry",
  package: "@aws-amplify/api-graphql",
  version: "4.10.3",
  cases: [lateCloseCase("fixed-close-late")],
};

/** The targets of C011 with their own peers, in the order of the report. */
export const latePeerTargets: readonly ValueTarget[] = [sockjsFallbackTimerTarget, amplifyRetryTarget];
