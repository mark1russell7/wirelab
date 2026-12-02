// The traces of the ws client and of the faye-websocket client for the replay gate of W11 (replay-gate.test-setup.ts).
import type { EventEmitter } from "node:events";
import type { Machine } from "@mark1russell7/algebra";
import { recordTrace, replay, watchFields, type TraceRecorder } from "@mark1russell7/algebra/replay";
import { FAYE_CLIENT, WS_CLIENT } from "@mark1russell7/machines";
import type faye from "faye-websocket";
import type Ws from "ws";

/** This map gives the state of the document `ws-client` for each value of the field `_readyState`. It is the view `readyState`. */
export const readyStateView: Readonly<Record<string, string>> = WS_CLIENT.observe?.["readyState"]?.states ?? {};

/** The values of `_readyState`. */
const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/** The event of the document for each event of the request of the upgrade. */
const REQUEST_EVENTS: Readonly<Record<string, string>> = {
  upgrade: "rx.upgrade",
  response: "rx.response",
  error: "connect-error",
  timeout: "handshake-timeout",
};

/** The event of the document for each event of the receiver. */
const RECEIVER_EVENTS: Readonly<Record<string, string>> = {
  conclude: "rx.close",
  error: "rx.error",
  message: "rx.message",
  ping: "rx.ping",
  pong: "rx.pong",
};

/** The event of the document for each event of the socket. */
const SOCKET_EVENTS: Readonly<Record<string, string>> = { end: "socket-end", error: "socket-error", close: "socket-close" };

/** The sender of a client. The client sets `onerror`, and the sender starts it with itself as `this`. */
interface Sender {
  onerror: (this: Sender, error: Error) => void;
}

/** The fields of a client that the trace reads or wraps. Each field is internal to ws 8.23.1. */
interface WsInternals {
  readonly _readyState: number;
  readonly _req: EventEmitter | null;
  readonly _receiver: EventEmitter;
  readonly _sender: Sender;
  readonly _socket: EventEmitter;
  close: (...args: unknown[]) => void;
  terminate: () => void;
}

/** The trace recorders of the clients of this test file, each with its document. The replay gate replays them after the tests of the file. */
const recorders: { readonly machine: Machine; readonly recorder: TraceRecorder }[] = [];

let gateArmed = false;

/**
 * This function records the transitions of `socket` for the document `ws-client` of `@mark1russell7/machines`. Start it
 * in the task of the constructor. It watches the field `_readyState`.
 *
 * - The listeners of the request, the receiver and the socket come first, so each event comes before the client acts.
 * - A wrap of `close`, `terminate` and the error callback of the sender records the calls of the application and of
 *   the sender.
 * - The receiver starts `close()` at a close frame and at an error. That close is part of `rx.close` or `rx.error`.
 * - The event close of the client is the event `closed`. It takes the change immediately before it.
 */
export function traceWs(socket: Ws, instance: string = `ws ${String(recorders.length + 1)}`, now?: () => number): TraceRecorder {
  const fields = socket as unknown as WsInternals;
  const stateOf = (): string => String(fields._readyState);
  const recorder = recordTrace({ instance, machine: WS_CLIENT.id, view: readyStateView, start: stateOf(), ...(now === undefined ? {} : { now }) });
  recorders.push({ machine: WS_CLIENT, recorder });
  watchFields(socket, ["_readyState"], () => recorder.change(stateOf()));
  const cause = (on: string): void => {
    recorder.event(on, "cause");
    recorder.change(stateOf());
  };
  // After an abort, the request can still give an error or a timeout. The client ignores them, so only CONNECTING records them.
  const request = fields._req;
  if (request === null) throw new Error("The client has no request of the upgrade.");
  for (const [name, on] of Object.entries(REQUEST_EVENTS)) {
    request.prependListener(name, () => {
      if (fields._readyState === CONNECTING) cause(on);
    });
  }
  // The receiver calls close() in its listeners of conclude and error. The flag is true in those listeners only.
  let receiving = false;
  socket.on("open", () => {
    const receiver = fields._receiver;
    for (const [name, on] of Object.entries(RECEIVER_EVENTS)) {
      receiver.prependListener(name, () => {
        receiving = true;
        cause(on);
      });
      receiver.on(name, () => {
        receiving = false;
      });
    }
    for (const [name, on] of Object.entries(SOCKET_EVENTS)) fields._socket.prependListener(name, () => cause(on));
    const sender = fields._sender;
    const onerror = sender.onerror;
    sender.onerror = function (this: Sender, error: Error): void {
      if (fields._readyState === OPEN || fields._readyState === CLOSING) cause("tx-error");
      onerror.call(this, error);
    };
  });
  // close() and terminate() change nothing in CLOSING or CLOSED, except an end of the socket. Thus they are no event there.
  const close = fields.close;
  fields.close = (...args: unknown[]): void => {
    if (!receiving && fields._readyState < CLOSING) cause("close");
    close.apply(socket, args);
  };
  const terminate = fields.terminate;
  fields.terminate = (): void => {
    if (fields._readyState < CLOSING) cause("terminate");
    terminate.apply(socket, []);
  };
  socket.on("close", () => {
    if (fields._readyState === CLOSED) recorder.event("closed");
  });
  return recorder;
}

/** This map gives the state of the document `faye-client` for each value of the field `readyState`. It is the view `readyState`. */
export const fayeReadyStateView: Readonly<Record<string, string>> = FAYE_CLIENT.observe?.["readyState"]?.states ?? {};

/** The close code that only the close timer of faye-websocket gives to `_beginClose`. A close frame with the code 1006 gives 1002. */
const CLOSE_TIMER_CODE = 1006;

/** The event of the document for each event of the driver that changes nothing in the client. */
const DRIVER_DATA_EVENTS: Readonly<Record<string, string>> = { message: "rx.message", ping: "rx.ping", pong: "rx.pong" };

/** The fields of a faye-websocket client that the trace reads or wraps. Each field is internal to faye-websocket 0.11.4. */
interface FayeInternals {
  readonly readyState: number;
  readonly _driver: EventEmitter;
  readonly _stream: EventEmitter;
  close: (...args: unknown[]) => void;
  _beginClose: (reason: string, code: number) => void;
  on: (event: string, listener: () => void) => void;
}

/**
 * This function records the transitions of `socket` for the document `faye-client` of `@mark1russell7/machines`.
 * Start it in the task of the constructor. It watches the field `readyState`, and it records nothing in CLOSED.
 *
 * - The listeners of the driver and of the TCP socket come first, so each event comes before the client acts.
 * - The driver gives `error`, then `close`, for a failed handshake or a refused frame. That close is part of the error.
 * - In CONNECTING, `close()` makes the driver give `close` at once. That close is part of `close`.
 * - A wrap of `_beginClose` sees the end of the close timer: it is the only caller with the code 1006.
 * - The event close of the client is the event `closed`. It takes the change immediately before it.
 */
export function traceFaye(socket: faye.Client, instance: string = `faye ${String(recorders.length + 1)}`, now?: () => number): TraceRecorder {
  const fields = socket as unknown as FayeInternals;
  const stateOf = (): string => String(fields.readyState);
  const live = (): boolean => fields.readyState < CLOSED;
  const recorder = recordTrace({ instance, machine: FAYE_CLIENT.id, view: fayeReadyStateView, start: stateOf(), ...(now === undefined ? {} : { now }) });
  recorders.push({ machine: FAYE_CLIENT, recorder });
  watchFields(socket, ["readyState"], () => recorder.change(stateOf()));
  const cause = (on: string): void => {
    if (!live()) return;
    recorder.event(on, "cause");
    recorder.change(stateOf());
  };
  // The flag `calling` is true in close(). The flag `failing` is true from an error of the driver to its close.
  let calling = false;
  let failing = false;
  const driver = fields._driver;
  driver.prependListener("open", () => cause("rx.upgrade"));
  driver.prependListener("error", () => {
    if (!live()) return;
    failing = true;
    cause(fields.readyState === CONNECTING ? "rx.response" : "rx.error");
  });
  driver.prependListener("close", () => {
    const partOfOther = calling || failing;
    failing = false;
    if (!partOfOther) cause("rx.close");
  });
  for (const [name, on] of Object.entries(DRIVER_DATA_EVENTS)) driver.prependListener(name, () => cause(on));
  for (const [name, on] of Object.entries(SOCKET_EVENTS)) fields._stream.prependListener(name, () => cause(on));
  // close() changes nothing in CLOSING or CLOSED. Thus it is no event there.
  const close = fields.close;
  fields.close = (...args: unknown[]): void => {
    if (fields.readyState < CLOSING) cause("close");
    calling = true;
    try {
      close.apply(socket, args);
    } finally {
      calling = false;
    }
  };
  const beginClose = fields._beginClose;
  fields._beginClose = (reason: string, code: number): void => {
    if (code === CLOSE_TIMER_CODE) cause("close-timeout");
    beginClose.call(socket, reason, code);
  };
  fields.on("close", () => {
    if (fields.readyState === CLOSED) recorder.event("closed");
  });
  return recorder;
}

/** This function tells that the replay gate starts after the tests of this file. The setup file of Vitest starts it. */
export function armReplayGate(): void {
  gateArmed = true;
}

/** This function gives true when the replay gate starts after the tests of this file. */
export const replayGateArmed = (): boolean => gateArmed;

/**
 * This function replays the trace of each client of this test file against its document, and gives each disagreement.
 * Then it forgets the traces.
 */
export function replayProblems(): string[] {
  const traced = recorders.splice(0);
  return [WS_CLIENT, FAYE_CLIENT].flatMap((machine) =>
    replay(
      machine,
      traced.filter((one) => one.machine === machine).flatMap((one) => one.recorder.transitions()),
    ),
  );
}
