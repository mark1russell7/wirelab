// The traces of the transports of @grpc/grpc-js for the replay gate of W11 (replay-gate.test-setup.ts).
import type { ClientHttp2Session } from "node:http2";
import { recordTrace, replay, type Replayable, type TraceRecorder, type Transition } from "@mark1russell7/algebra/replay";
import { GRPC_JS } from "@mark1russell7/machines";
import grpc from "@grpc/grpc-js";
import { Http2SubchannelConnector } from "@grpc/grpc-js/build/src/transport.js";

/** This map gives the state of the document `grpc-js` for each value that a trace records. The value is the state. */
const view: Readonly<Record<string, string>> = Object.fromEntries(Object.keys(GRPC_JS.states).map((state) => [state, state]));

/**
 * The steps of grpc-js that the document of `@mark1russell7/machines` 0.4.11 does not have. The replay found each of
 * them. The document has no cancel of a call and no close of the client. A test of this file fails when a new version of the document has a step of this list.
 */
export const ADDED_STEPS: Replayable["transitions"] = [
  { id: "gj.cancel", from: "waiting", on: "app.cancel", to: "idle", note: "The application cancels the last call in flight: RST_STREAM, and the transport stays" },
  { id: "gj.close", from: "idle", on: "app.close", to: "ended", note: "The application closes the last client of the connection: transport.shutdown() closes the session" },
  { id: "gj.ready-idle", from: "opening", on: "rx.settings", to: "idle", note: "The queued call ended before the transport was ready, thus the transport is ready with no call" },
];

/** The document that the gate replays against: `grpc-js` of `@mark1russell7/machines` with the steps of `ADDED_STEPS`. */
const DOCUMENT: Replayable = { id: GRPC_JS.id, states: GRPC_JS.states, transitions: [...GRPC_JS.transitions, ...ADDED_STEPS] };

/** The fields and methods of a subchannel call that the trace reads or wraps. */
interface CallInternals {
  getStatus: () => { readonly code: number } | null;
  cancelWithStatus: (status: number, details: string) => void;
}

/** The fields and methods of a transport that the trace reads or wraps. Each one is internal to grpc-js 1.14.7. */
interface TransportInternals {
  readonly session: ClientHttp2Session;
  readonly activeCalls: ReadonlySet<CallInternals>;
  readonly disconnectHandled: boolean;
  addActiveCall: (call: CallInternals) => void;
  removeActiveCall: (call: CallInternals) => void;
  shutdown: () => void;
}

/** The methods of a connector that the trace wraps. A connector makes one connection at a time. */
interface ConnectorInternals {
  connect: (...args: unknown[]) => Promise<unknown>;
  tcpConnect: (...args: unknown[]) => Promise<unknown>;
  createSession: (...args: unknown[]) => Promise<TransportInternals>;
}

/** The errors of a connect that tell a close of the socket with no error. Each other error is an error of the socket. */
const CLOSED_IN_CONNECT = /Socket closed|Failed to connect|Connection closed before/;

/** The trace recorder of each connection of this test file. The replay gate replays them after the tests of the file. */
const recorders: TraceRecorder[] = [];

let gateArmed = false;

/** This function gives the event of the document for the end of `call`. `local` is the status that the client gave to it. */
function endOf(local: number | undefined): string {
  if (local === grpc.status.DEADLINE_EXCEEDED) return "timer.deadline";
  // The client also ends a call when it refuses the reply, for example a message above the limit. The reply ends that call.
  return local === grpc.status.CANCELLED ? "app.cancel" : "rx.reply";
}

/** This function records the life of a ready transport on `recorder`, from the first SETTINGS of the server. */
function traceTransport(transport: TransportInternals, recorder: TraceRecorder): void {
  const localStatus = new Map<CallInternals, number>();
  let ended = false;
  let closing = false;
  let queued = true;
  const stateOf = (): string => (transport.disconnectHandled ? "ended" : transport.activeCalls.size > 0 ? "waiting" : "idle");
  const end = (on: string): void => {
    if (ended) return;
    ended = true;
    // A close of the client waits for the calls in flight. An end of the connection before them is not from the client.
    recorder.event(closing && transport.activeCalls.size === 0 ? "app.close" : on, "cause");
    recorder.change("ended");
  };
  // The queued call goes out in the turn of the event loop of the SETTINGS. This callback is before the end of that task.
  setImmediate(() => {
    if (queued) recorder.change(stateOf());
    queued = false;
  });
  recorder.event("rx.settings", "cause");
  const { session } = transport;
  session.prependOnceListener("goaway", () => end("rx.goaway"));
  session.prependOnceListener("error", () => end("socket.error"));
  session.prependOnceListener("close", () => end("peer.fin"));
  session.socket.prependOnceListener("close", (hadError: boolean) => end(hadError ? "socket.error" : "peer.fin"));
  // The document has one call at a time. Calls at the same time on one transport are one stay in `waiting`.
  const add = transport.addActiveCall;
  transport.addActiveCall = (call): void => {
    const cancel = call.cancelWithStatus;
    call.cancelWithStatus = (status, details): void => {
      if (call.getStatus() === null) localStatus.set(call, status);
      cancel.call(call, status, details);
    };
    const first = transport.activeCalls.size === 0 && !ended;
    if (first && !queued) recorder.event("app.call", "cause");
    queued = false;
    add.call(transport, call);
    if (first) recorder.change(stateOf());
  };
  const remove = transport.removeActiveCall;
  transport.removeActiveCall = (call): void => {
    remove.call(transport, call);
    if (transport.activeCalls.size > 0 || ended) return;
    recorder.event(endOf(localStatus.get(call)), "cause");
    recorder.change(stateOf());
  };
  const shutdown = transport.shutdown;
  transport.shutdown = (): void => {
    closing = true;
    shutdown.call(transport);
  };
}

/**
 * This function records the transitions of each connection that `@grpc/grpc-js` makes in this process, for the document
 * `grpc-js` of `@mark1russell7/machines`. The clients of one target share a connection, thus the trace is of the
 * connection and not of the client. It wraps the connector, and it gives a function that restores the connector.
 *
 * - A connect is the event `app.call`: the first call takes the channel out of IDLE.
 * - The end of the TCP connect is `socket.connect`. The first SETTINGS of the server are `rx.settings`.
 * - A close of the channel by the application is `app.close`, and a cancel of a call is `app.cancel`.
 */
export function traceGrpcJs(now?: () => number): () => void {
  const connector = Http2SubchannelConnector.prototype as unknown as ConnectorInternals;
  const { connect, tcpConnect, createSession } = connector;
  const live = new WeakMap<ConnectorInternals, TraceRecorder>();
  connector.connect = function (this: ConnectorInternals, ...args): Promise<unknown> {
    const recorder = recordTrace({
      instance: `grpc-js ${String(recorders.length + 1)}`,
      machine: GRPC_JS.id,
      view,
      start: "[none]",
      defer: (run) => void setImmediate(run),
      ...(now === undefined ? {} : { now }),
    });
    recorders.push(recorder);
    live.set(this, recorder);
    recorder.event("app.call", "cause");
    recorder.change("connecting");
    const connected = connect.apply(this, args);
    connected.catch((error: unknown) => {
      recorder.event(CLOSED_IN_CONNECT.test(String(error)) ? "peer.fin" : "socket.error", "cause");
      recorder.change("ended");
    });
    return connected;
  };
  connector.tcpConnect = function (this: ConnectorInternals, ...args): Promise<unknown> {
    const opened = tcpConnect.apply(this, args);
    opened.then(
      () => {
        live.get(this)?.event("socket.connect", "cause");
        live.get(this)?.change("opening");
      },
      () => undefined,
    );
    return opened;
  };
  connector.createSession = function (this: ConnectorInternals, ...args): Promise<TransportInternals> {
    const ready = createSession.apply(this, args);
    ready.then(
      (transport) => {
        const recorder = live.get(this);
        if (recorder !== undefined) traceTransport(transport, recorder);
      },
      () => undefined,
    );
    return ready;
  };
  return () => {
    Object.assign(connector, { connect, tcpConnect, createSession });
  };
}

/** This function tells that the replay gate starts after the tests of this file. The setup file of Vitest starts it. */
export function armReplayGate(): void {
  gateArmed = true;
}

/** This function gives true when the replay gate starts after the tests of this file. */
export const replayGateArmed = (): boolean => gateArmed;

/** This function gives the transitions of each connection of this test file, in the order of the connects. */
export const tracedTransitions = (): Transition[] => recorders.flatMap((recorder) => recorder.transitions());

/** This function replays the trace of each connection of this test file against the document, and gives each disagreement. Then it forgets the traces. */
export function replayProblems(): string[] {
  return replay(DOCUMENT, recorders.splice(0).flatMap((recorder) => recorder.transitions()));
}
