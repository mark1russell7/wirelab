/**
 * The lifecycle targets whose client is in a worker. `sockjs-client` gets a page that loads. The real-time provider of
 * `@aws-amplify/api-graphql` gets a WebSocket class of the worker. The modules of the workers are `lifecycle-sockjs.ts`
 * and `lifecycle-amplify.ts`.
 */
import { openDriverInWorker, runCellInWorker } from "./lifecycle-worker.ts";
import type { LifecycleCell, LifecycleTarget } from "./target.ts";

/** This function gives the URL of a module of a worker in the folder `src/workers`. */
const moduleOf = (file: string): string => new URL(`../workers/${file}`, import.meta.url).href;

/** A cell and the name of its function in the module of the worker. */
type NamedCell = LifecycleCell & { readonly name: string };

/** The time in ms for one cell of `sockjs-client`. */
const SOCKJS_CELL_MS = 10_000;

/** The cells of `sockjs-client`. */
const SOCKJS_CELLS: readonly NamedCell[] = [
  { call: "close", phase: "handshake", control: true, detail: "close() while xhr-streaming waits for its open frame, after the load of the page", name: "close-before-open-frame" },
  { call: "close", phase: "connecting", detail: "close() while xhr-streaming waits for the load of the page", name: "close-during-page-load" },
];

/** This function gives the name of the function of `cell` in the module of the worker. */
function nameOf(cells: readonly NamedCell[], cell: LifecycleCell): string {
  const named = cells.find((one) => one.detail === cell.detail);
  if (named === undefined) throw new Error(`The target has no cell "${cell.detail}".`);
  return named.name;
}

/** The lifecycle target of `sockjs-client`. */
export const sockjsLifecycleTarget: LifecycleTarget = {
  id: "sockjs-client/page",
  package: "sockjs-client",
  version: "1.6.1",
  cells: SOCKJS_CELLS,
  run: (cell) => runCellInWorker(moduleOf("lifecycle-sockjs.ts"), nameOf(SOCKJS_CELLS, cell), SOCKJS_CELL_MS),
  sequence: {
    calls: ["close"],
    detail: "close() of an open client on xhr-streaming, after the load of the page. A SockJS client has no connect after its close.",
    open: () => openDriverInWorker(moduleOf("lifecycle-sockjs.ts"), "close", SOCKJS_CELL_MS),
  },
};

/** The time in ms for one cell of the provider. A cell with a retry waits 15 s for the ack, and up to 5 s for the retry. */
const AMPLIFY_CELL_MS = 40_000;

/**
 * The time in ms for the provider to agree with the model after a step. The provider closes its socket 1 s after the last
 * unsubscribe, and an unsubscribe during a connect waits for the connect.
 */
const AMPLIFY_SETTLE_MS = 4_000;

/**
 * This function gives the lifecycle target of the provider of `release`. When `paused` has a reason, the random sequences
 * skip the target, and the traces of C013 still use its driver.
 */
function amplifyTarget(release: "base" | "next", id: string, version: string, paused?: string): LifecycleTarget {
  const cells: readonly NamedCell[] = [
    { call: "subscribe", phase: "handshake", control: true, detail: "a subscription whose WebSocket gets its connection_ack", name: `${release}-ack` },
    {
      call: "subscribe",
      phase: "handshake",
      detail: "a subscription whose first WebSocket gets no connection_ack in 15 s, and whose retry WebSocket gets it",
      name: `${release}-retry`,
    },
  ];
  return {
    id,
    package: "@aws-amplify/api-graphql",
    version,
    cells,
    run: (cell) => runCellInWorker(moduleOf("lifecycle-amplify.ts"), nameOf(cells, cell), AMPLIFY_CELL_MS),
    sequence: {
      calls: ["subscribe", "close"],
      detail: "subscriptions of a client, and a close that unsubscribes each subscription",
      settleMs: AMPLIFY_SETTLE_MS,
      ...(paused !== undefined && { paused }),
      open: () => openDriverInWorker(moduleOf("lifecycle-amplify.ts"), release, AMPLIFY_CELL_MS),
    },
  };
}

/** The lifecycle target of the provider of `aws-amplify` 6.22.2. */
export const amplifyLifecycleTarget: LifecycleTarget = amplifyTarget("base", "aws-amplify/realtime", "4.10.2");

/**
 * The lifecycle target of the provider of the commit of the fix of F0218 (`amplify-js` #15029). The fix of F0217
 * (`amplify-js` #15027) came later, so this build still has F0217.
 *
 * The random sequences skip this target. In CI, its sequence `[close, settle, subscribe, close, settle]` kept the socket
 * open for more than 4 s. On this computer, the same seed passes. The trace of W26-R45 replays the sequence on the two
 * builds. Then the target gets its sequences again.
 */
export const amplifyFixedLifecycleTarget: LifecycleTarget = amplifyTarget(
  "next",
  "aws-amplify-c08112f/realtime",
  "4.10.3-unstable-c08112f-20261126145215",
  "W26-R45: the sequence [close, settle, subscribe, close, settle] failed in CI only",
);
