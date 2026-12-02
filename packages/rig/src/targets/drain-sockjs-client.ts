/**
 * The scenarios of C004 for `sockjs-client`, on the scripted server of `@wirelab/suite-sockjs`. The client closes
 * after an open, while a transport connects, or while the request of `/info` is pending. The scripted server ends each
 * connection at its close, and that end clears the timer of `/info`. So the scenario of F0068 counts the requests of
 * `/info` that start after `close()`.
 *
 * The scripted server listens on the route of `src/peer-route.ts`. Thus at the rung `container`, each request and each
 * WebSocket of the client goes through the fault proxy.
 */
import { openFrame, sockServerOptions, startClient, until, type ClientOptions, type Session, type SessionScript } from "@wirelab/suite-sockjs";
import { startPeer } from "../peer-route.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** This function starts the scripted server of `script` on the route, and a client with `client` on it. */
async function startSession(script: SessionScript, client: ClientOptions): Promise<Session> {
  return startClient(await startPeer(sockServerOptions(script)), client);
}

/** The option `timeout` of the client in ms. A transport timer that stays after `close()` keeps the worker alive this long. */
const TIMEOUT_MS = 6_000;

/** This function opens a session on the WebSocket transport, waits for the open event, and then ends the session. */
async function closeAfterOpen(): Promise<EscapeOutcome> {
  const s = await startSession({ frames: [openFrame] }, { transports: ["websocket"], timeout: TIMEOUT_MS });
  try {
    await s.opened(3_000);
    return { settled: true, outcome: "open event, then close()" };
  } finally {
    await s.end();
  }
}

/**
 * This function starts the transport `xhr-streaming`. The server sends the prelude and holds the reply with no open
 * frame. When the receiving request arrives, the client closes.
 */
async function closeWhileTransportConnects(): Promise<EscapeOutcome> {
  const s = await startSession({ info: { websocket: false }, frames: [] }, { transports: ["xhr-streaming"], timeout: TIMEOUT_MS });
  try {
    await until(() => s.receives().length > 0, 3_000);
    s.socket.close();
    await until(() => s.closed() !== undefined, 3_000);
    return { settled: true, outcome: "close() while xhr-streaming connects, then a close event" };
  } finally {
    await s.end();
  }
}

/**
 * The option `timeout` of the client in ms in the fallback scenarios. It is longer than `rto` times the round trips of a local run.
 * The open frame of the control comes `POLL_OPEN_MS` after the start of `xhr-polling`, 500 ms before this timeout. The proxy of
 * the rung `container` adds approximately 50 ms of delay and 15 ms of split gaps to a connection (`src/container/plan.ts`), so
 * the margin stays sufficient.
 */
const FALLBACK_TIMEOUT_MS = 2_000;

/** The time in ms after the start of `xhr-polling` before the server sends the open frame. */
const POLL_OPEN_MS = 1_500;

/**
 * This function starts the transport `websocket`, and the server ends the WebSocket with no frame after `failMs`. The
 * client then starts `xhr-polling`, and the server sends the open frame `POLL_OPEN_MS` later. That is inside the
 * timer of `xhr-polling`. When the timer of `websocket` stays, it starts `FALLBACK_TIMEOUT_MS` after the start of
 * `websocket`, before the open frame, and it stops `xhr-polling` (F0096). The scenario gives that callback as a late
 * run.
 */
async function fallbackAfterWebSocketFails(failMs: number): Promise<EscapeOutcome> {
  const s = await startSession(
    // The delay of the open frame starts at the poll request of xhr-polling.
    { webSocketSteps: [{ destroy: true, delayMs: failMs }], openDelayMs: POLL_OPEN_MS },
    { transports: ["websocket", "xhr-polling"], timeout: FALLBACK_TIMEOUT_MS },
  );
  try {
    await until(() => s.events.some((one) => one.kind === "open" || one.kind === "close"), failMs + FALLBACK_TIMEOUT_MS + 1_000);
    const close = s.closed();
    const opened = s.events.some((one) => one.kind === "open");
    if (opened) return { settled: true, outcome: "open event on xhr-polling", lateCallbacks: 0 };
    if (close === undefined) return { settled: false, outcome: "no open event and no close event" };
    const late = close.at < failMs + FALLBACK_TIMEOUT_MS ? 1 : 0;
    return { settled: true, outcome: `close ${String(close.code)} ${String(close.reason)} at ${String(Math.round(close.at))} ms`, lateCallbacks: late };
  } finally {
    await s.end();
  }
}

/** The time in ms that the server holds the reply of `/info`. It is longer than each scenario of `/info`. */
const INFO_HOLD_MS = 10_000;

/** The time in ms that a scenario of `/info` waits for a request of `/info` after the close event. */
const INFO_WAIT_MS = 500;

/**
 * This function starts a client, and the server holds the reply of `/info`. With `pending`, the client closes when the
 * request of `/info` arrives. Without it, the client closes before the timer of 0 ms that starts the request. Each
 * request of `/info` that starts after `close()` is a late run of that timer callback (F0068).
 */
async function closeWithInfo(pending: boolean): Promise<EscapeOutcome> {
  const s = await startSession({ infoReply: { delayMs: INFO_HOLD_MS } }, { transports: ["xhr-polling"], timeout: TIMEOUT_MS });
  try {
    if (pending && !(await until(() => s.infos().length > 0, 3_000))) return { settled: false, outcome: "no request of /info in 3000 ms" };
    const before = s.infos().length;
    s.socket.close();
    if (!(await until(() => s.closed() !== undefined, 3_000))) return { settled: false, outcome: "no close event in 3000 ms" };
    await until(() => s.infos().length > before, INFO_WAIT_MS);
    const late = s.infos().length - before;
    return { settled: true, outcome: `close event, ${String(late)} requests of /info after close()`, lateCallbacks: late };
  } finally {
    await s.end();
  }
}

/** The scenarios of the targets `sockjs-client/timers`, `sockjs-client/fallback` and `sockjs-client/info`. */
export const scenarios: EscapeScenarios = {
  "close-after-open": closeAfterOpen,
  "close-while-transport-connects": closeWhileTransportConnects,
  "fallback-after-websocket-fails-at-once": () => fallbackAfterWebSocketFails(0),
  "fallback-after-websocket-fails-late": () => fallbackAfterWebSocketFails(1_000),
  "close-while-info-pending": () => closeWithInfo(true),
  "close-before-info-request": () => closeWithInfo(false),
};
