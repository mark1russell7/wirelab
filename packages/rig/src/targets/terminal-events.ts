/**
 * The targets of C014: the terminal events of a WebSocket-like API. Each case starts one peer script on a client. It
 * gives the `open`, `error` and `close` events of the client, with the code, the reason and `wasClean` of each close.
 * The expected value of a case is the event sequence of the native `WebSocket` of Node.js for the same script
 * (`NATIVE_EVENTS` of `terminal-peer.ts`). Each peer listens on the route of `src/peer-route.ts`.
 */
import { Worker } from "node:worker_threads";
import { openFrame } from "@wirelab/suite-sockjs";
import ReconnectingWebSocket from "partysocket/ws";
import { webSocket } from "rxjs/webSocket";
import { outcomeOf } from "../outcome.ts";
import { startRoutedSession } from "./routed-session.ts";
import type { ValueCase, ValueTarget } from "./target.ts";
import {
  closeText,
  isClose,
  NATIVE_EVENTS,
  nativeScriptOf,
  partysocketEvents,
  record,
  withQuietPeer,
  type PartyScript,
  type Script,
  type TerminalWorkerInput,
  type TerminalWorkerMessage,
  type WorkerRuntime,
} from "./terminal-peer.ts";
import { until } from "./until.ts";

/** The time limit of each case, in milliseconds. A case of a worker also starts the worker in this time. */
const LIMIT_MS = 10_000;

/** The limit in ms of each wait for an event of a case. */
const WAIT_MS = 4_000;

/** The cell of a case: the values of the dimensions of C014. */
interface Cell {
  readonly case: "close() while connecting" | "close() before the inner socket exists" | "close by unsubscribe" | "empty reason" | "unclean close";
  readonly runtime: "browser" | "node" | "react-native";
}

/** This function gives the case of `call`. The expected value is the events of the native `WebSocket` for `script`. */
function terminalCase(cell: Cell, what: string, control: boolean, script: Script, call: () => Promise<readonly string[]>): ValueCase {
  return {
    dims: { case: cell.case, runtime: cell.runtime },
    detail: `${cell.case} | ${what}`,
    ...(control ? { control: true } : {}),
    expected: NATIVE_EVENTS[script],
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/**
 * This function subscribes to a `webSocket` subject of `rxjs` on the native `WebSocket`, and records its observers. The
 * `openObserver` gives `open`, the `closingObserver` gives `closing`, and the `closeObserver` gives the close event. After
 * the open, the app completes the subject, or unsubscribes its last subscriber. The function reads at the close event.
 */
function rxjsEvents(step: "complete" | "unsubscribe"): Promise<readonly string[]> {
  return withQuietPeer(async (url) => {
    const events: string[] = [];
    const subject = webSocket<string>({
      url,
      WebSocketCtor: WebSocket,
      openObserver: { next: () => events.push("open") },
      closingObserver: { next: () => events.push("closing") },
      closeObserver: { next: (event) => events.push(closeText(event)) },
    });
    const subscription = subject.subscribe({ error: () => undefined });
    try {
      await until("the open of the subject", () => events.includes("open"), WAIT_MS);
      if (step === "complete") subject.complete();
      else subscription.unsubscribe();
      await until("the close event of the subject", () => events.some(isClose), WAIT_MS);
      return [...events];
    } finally {
      subscription.unsubscribe();
    }
  });
}

/**
 * The target `rxjs/websocket-close`. The docs of `webSocket` tell that the `closingObserver` watches a close that an
 * unsubscription causes. The close of `complete()` starts it. The close of the last unsubscribe does not start it (F0005).
 */
export const rxjsCloseTarget: ValueTarget = {
  id: "rxjs/websocket-close",
  package: "rxjs",
  version: "7.8.2",
  cases: [
    terminalCase({ case: "close by unsubscribe", runtime: "node" }, "complete() of the subject after the open", true, "close-closing", () => rxjsEvents("complete")),
    terminalCase({ case: "close by unsubscribe", runtime: "node" }, "unsubscribe() of the last subscriber after the open", false, "close-closing", () => rxjsEvents("unsubscribe")),
  ],
};

/** This function gives the case of a `partysocket` script on `runtime`. */
function partyCase(runtime: Cell["runtime"], cell: Cell["case"], what: string, control: boolean, script: PartyScript, call: () => Promise<readonly string[]>): ValueCase {
  return terminalCase({ case: cell, runtime }, what, control, nativeScriptOf(script), call);
}

/** The text of each `partysocket` script, for the detail of a case. */
const PARTY_TEXT: Readonly<Record<PartyScript, string>> = {
  "close-bye": 'close(1000, "bye") after the open',
  "close-empty": "close(1000) after the open, with no reason",
  "peer-close": 'the peer closes with 4000 "bye"',
  "peer-drop": "the peer ends the TCP connection with no close frame",
  "close-first-tick": "close() in the first tick after the constructor",
  "close-url-pending": "close() while the URL provider is pending",
  "close-in-wait": "close() in the wait before the next connection",
  "close-connecting": "close() while the inner socket connects",
};

/** The cell of each `partysocket` script. */
const PARTY_CELL: Readonly<Record<PartyScript, Cell["case"]>> = {
  "close-bye": "empty reason",
  "close-empty": "empty reason",
  "peer-close": "unclean close",
  "peer-drop": "unclean close",
  "close-first-tick": "close() before the inner socket exists",
  "close-url-pending": "close() before the inner socket exists",
  "close-in-wait": "close() before the inner socket exists",
  "close-connecting": "close() while connecting",
};

/** The controls of the `partysocket` targets: the scripts where each runtime gives the native events. */
const PARTY_CONTROLS: ReadonlySet<PartyScript> = new Set<PartyScript>(["close-bye", "peer-close"]);

/**
 * This function starts `script` on `partysocket/ws` in a new worker with the globals of `runtime`, and gives its events.
 * A failure in the worker, an exit with no events and a time past `LIMIT_MS` give an error.
 */
function partysocketInWorker(runtime: WorkerRuntime, script: PartyScript): Promise<readonly string[]> {
  return new Promise<readonly string[]>((resolve, reject) => {
    const workerData: TerminalWorkerInput = { runtime, script };
    const worker = new Worker(new URL("../workers/terminal-events-partysocket.ts", import.meta.url), { workerData });
    let done = false;
    const end = (finish: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      finish();
      void worker.terminate();
    };
    const limit = setTimeout(() => end(() => reject(new Error(`The worker of "${script}" gave no events in ${String(LIMIT_MS)} ms.`))), LIMIT_MS);
    worker.on("message", (message: TerminalWorkerMessage) => end(() => (message.kind === "events" ? resolve(message.events) : reject(new Error(message.message)))));
    worker.once("error", (error) => end(() => reject(error)));
    worker.once("exit", (code) => end(() => reject(new Error(`The worker of "${script}" ended with code ${String(code)} and no events.`))));
  });
}

/** This function gives the cases of the `partysocket` scripts `scripts` on `runtime`. */
function partyCases(runtime: Cell["runtime"], scripts: readonly PartyScript[], controls: ReadonlySet<PartyScript>): ValueCase[] {
  return scripts.map((script) =>
    partyCase(runtime, PARTY_CELL[script], PARTY_TEXT[script], controls.has(script), script, () =>
      runtime === "node" ? partysocketEvents(ReconnectingWebSocket, script) : partysocketInWorker(runtime, script),
    ),
  );
}

/** The package and the version of the `partysocket` targets. */
const PARTYSOCKET = { package: "partysocket", version: "1.3.0" } as const;

/**
 * The target `partysocket/ws-node`. In Node.js, a listener gets the reason "unknown reason" for an empty reason, and
 * `wasClean` true for each close (F0044). A close() before the inner socket exists gives no close event (F0045). A
 * close() while the inner socket connects gives a clean close 1000 and no error event (F0267).
 */
export const partysocketNodeTarget: ValueTarget = {
  id: "partysocket/ws-node",
  ...PARTYSOCKET,
  cases: partyCases("node", ["close-bye", "close-empty", "peer-close", "peer-drop", "close-first-tick", "close-url-pending", "close-in-wait", "close-connecting"], PARTY_CONTROLS),
};

/**
 * The target `partysocket/ws-browser`. A worker loads `partysocket/ws` with no global `process`, so the module takes
 * its browser runtime. A copy of an event of the inner socket is correct. A copy of an own close event of `partysocket`
 * has the code "close" and an `Event` as its reason (F0037).
 */
export const partysocketBrowserTarget: ValueTarget = {
  id: "partysocket/ws-browser",
  ...PARTYSOCKET,
  cases: partyCases("browser", ["peer-close", "close-empty", "peer-drop"], PARTY_CONTROLS),
};

/**
 * The target `partysocket/ws-react-native`. A worker loads `partysocket/ws` with a `navigator` of React Native. The
 * module then copies events as in Node.js. Thus an empty reason becomes "unknown reason", and an unclean close is clean
 * (F0044).
 */
export const partysocketReactNativeTarget: ValueTarget = {
  id: "partysocket/ws-react-native",
  ...PARTYSOCKET,
  cases: partyCases("react-native", ["close-bye", "close-empty", "peer-close", "peer-drop"], PARTY_CONTROLS),
};

/** The close calls of an open client: with a reason, with no reason and with no arguments. */
const SOCK_CLOSES = {
  bye: (socket) => socket.close(1000, "bye"),
  empty: (socket) => socket.close(1000),
  bare: (socket) => socket.close(),
} as const satisfies Record<string, (socket: { close(code?: number, reason?: string): void }) => void>;

/** The steps of a `sockjs-client` case: a close call of an open client, or a close() while the client connects. */
type SockStep = keyof typeof SOCK_CLOSES | "info" | "transport";

/**
 * This function starts a client of `sockjs-client` on the scripted SockJS server of `@wirelab/suite-sockjs`, and gives
 * its events. In the step `info`, the server holds the reply of `/info`. In the step `transport`, the server sends the
 * prelude of `xhr-streaming` and no open frame. The client then starts close(). The function reads at the close event,
 * because the client is then in the state CLOSED.
 */
async function sockjsEvents(step: SockStep): Promise<readonly string[]> {
  const close = step === "info" || step === "transport" ? undefined : SOCK_CLOSES[step];
  const s =
    step === "info"
      ? await startRoutedSession({ infoReply: { delayMs: 3_000 } }, { transports: ["xhr-polling"] })
      : await startRoutedSession({ info: { websocket: false }, frames: close === undefined ? [] : [openFrame] }, { transports: ["xhr-streaming"] });
  const events: string[] = [];
  record(s.socket, events);
  try {
    if (step === "info") await until("the request of /info", () => s.infos().length > 0, WAIT_MS);
    else if (step === "transport") await until("the prelude of xhr-streaming", () => s.events.some((one) => one.kind === "heartbeat"), WAIT_MS);
    else await until("the open event", () => events.includes("open"), WAIT_MS);
    (close ?? SOCK_CLOSES.bare)(s.socket);
    await until("the close event of the client", () => events.some(isClose), WAIT_MS);
    return [...events];
  } finally {
    await s.end();
  }
}

/**
 * The target `sockjs-client/close-events`. A close() while the client connects gives close 1000 with `wasClean` true.
 * The native `WebSocket` gives an error event, then close 1006 with `wasClean` false (F0094). A close() of an open
 * client with no reason gives the reason "Normal closure", and the native `WebSocket` gives an empty reason (F0268).
 */
export const sockjsCloseTarget: ValueTarget = {
  id: "sockjs-client/close-events",
  package: "sockjs-client",
  version: "1.6.1",
  cases: [
    terminalCase({ case: "close() while connecting", runtime: "node" }, 'close(1000, "bye") after the open on xhr-streaming', true, "close-bye", () => sockjsEvents("bye")),
    terminalCase({ case: "empty reason", runtime: "node" }, "close(1000) after the open on xhr-streaming, with no reason", false, "close-empty", () => sockjsEvents("empty")),
    terminalCase({ case: "empty reason", runtime: "node" }, "close() after the open on xhr-streaming, with no code", false, "close-bare", () => sockjsEvents("bare")),
    terminalCase({ case: "close() while connecting", runtime: "node" }, "close() while /info is pending", false, "close-connecting", () => sockjsEvents("info")),
    terminalCase({ case: "close() while connecting", runtime: "node" }, "close() while xhr-streaming waits for its open frame", false, "close-connecting", () =>
      sockjsEvents("transport"),
    ),
  ],
};

/** The value targets of C014. */
export const terminalEventTargets: readonly ValueTarget[] = [rxjsCloseTarget, partysocketNodeTarget, partysocketBrowserTarget, partysocketReactNativeTarget, sockjsCloseTarget];
