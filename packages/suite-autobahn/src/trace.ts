// The trace of the ws client for the replay gate of W11 (replay-gate.test-setup.ts).
import type { EventEmitter } from "node:events";
import { recordTrace, replay, watchFields, type TraceRecorder } from "@mark1russell7/algebra/replay";
import { WS_CLIENT } from "@mark1russell7/machines";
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

/** The trace recorders of the clients of this test file. The replay gate replays them after the tests of the file. */
const recorders: TraceRecorder[] = [];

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
  recorders.push(recorder);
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

/** This function tells that the replay gate starts after the tests of this file. The setup file of Vitest starts it. */
export function armReplayGate(): void {
  gateArmed = true;
}

/** This function gives true when the replay gate starts after the tests of this file. */
export const replayGateArmed = (): boolean => gateArmed;

/**
 * This function replays the trace of each ws client of this test file against the document `ws-client`, and gives each
 * disagreement. Then it forgets the traces.
 */
export function replayProblems(): string[] {
  const transitions = recorders.splice(0).flatMap((recorder) => recorder.transitions());
  return replay(WS_CLIENT, transitions);
}
