// The traces of the HTTP/2 session managers of @connectrpc/connect-node for the replay gate of W11 (replay-gate.test-setup.ts).
import type { ClientHttp2Session, ClientHttp2Stream } from "node:http2";
import { Http2SessionManager } from "@connectrpc/connect-node";
import { recordTrace, replay, type Replayable, type TraceRecorder, type Transition } from "@mark1russell7/algebra/replay";

/** The states in which a request finds the manager. Each one is a value of `state()` of the manager. */
const STATES = ["closed", "connecting", "idle", "open", "verifying", "error"] as const;

/** The states with a ready session. */
const READY = ["idle", "open", "verifying"] as const;

/**
 * The machine of one `Http2SessionManager` of `@connectrpc/connect-node` 2.3.2, from its source `http2-session-manager.js`.
 * The states are the values of `state()`. `@mark1russell7/machines` 0.4.11 has no document of this client. A test of this
 * suite fails when a new version has one. The gate then replays against that document.
 */
export const SESSION_MANAGER: Replayable = {
  id: "connect-node-session",
  states: Object.fromEntries(STATES.map((state) => [state, state === "closed" ? { initial: true } : {}])),
  transitions: [
    { id: "cn.connect", from: ["closed", "error"], on: "app.request", to: "connecting", note: "a request or connect() opens a connection" },
    { id: "cn.reconnect", from: ["idle", "open"], on: "app.request", to: "connecting", note: "after a GOAWAY, or after an end of the session that has no event yet" },
    { id: "cn.verify", from: ["idle", "open"], on: "app.request", to: "verifying", note: "no byte came for longer than pingIntervalMs, thus a PING goes out first" },
    ...(["connecting", ...READY] as const).map((state) => ({ id: `cn.request.${state}`, from: state, on: "app.request", to: state, note: "the request uses the connection of the manager" })),
    { id: "cn.connected", from: "connecting", on: "socket.connect", to: "idle", note: "the session is ready with no stream" },
    { id: "cn.connect-failed", from: "connecting", on: ["connect.error", "timer.connect"], to: "error", note: "an error of the connect, or no connection in connectTimeoutMs" },
    { id: "cn.stream", from: ["idle", "open"], on: "stream.open", to: "open" },
    { id: "cn.stream-end", from: "open", on: "stream.close", to: "open", note: "a different stream is open" },
    { id: "cn.last-stream-end", from: "open", on: "stream.close", to: "idle", note: "the idle timer starts" },
    { id: "cn.stream-verifying", from: "verifying", on: ["stream.open", "stream.close"], to: "verifying" },
    ...READY.map((state) => ({ id: `cn.goaway.${state}`, from: state, on: "rx.goaway", to: state, note: "the streams end on the old connection, and the next request opens a new one" })),
    { id: "cn.goaway-idle", from: ["idle", "verifying"], on: "rx.goaway", to: "closed", note: "a GOAWAY with NO_ERROR and no open stream ends the connection" },
    { id: "cn.verified", from: "verifying", on: "rx.ping-ack", to: "idle" },
    { id: "cn.verified-open", from: "verifying", on: "rx.ping-ack", to: "open" },
    { id: "cn.verify-failed", from: ["closed", "error"], on: "verify.failed", to: "connecting", note: "the session ended during the verification, and the manager opens a new one" },
    { id: "cn.idle", from: ["idle", "verifying"], on: "timer.idle", to: "closed", note: "no stream for idleConnectionTimeoutMs" },
    { id: "cn.ended", from: [...READY], on: "socket.close", to: "closed" },
    { id: "cn.failed", from: [...READY], on: ["socket.error", "timer.ping-timeout"], to: "error" },
    { id: "cn.abort", from: [...STATES], on: "app.abort", to: "closed", note: "abort() with no reason, or with a reason of the code canceled" },
    { id: "cn.abort-reason", from: [...STATES], on: "app.abort", to: "error", note: "abort() with a different reason" },
    ...(["closed", "error"] as const).map((state) => ({ id: `cn.connect-aborted.${state}`, from: state, on: "connect.aborted", to: state, note: "the connect that abort() stopped ends" })),
  ],
};

/** The fields of a state of the manager that the trace reads or wraps. Each one is internal to connect-node 2.3.2. */
type ManagerState =
  | { readonly t: "closed" | "error" }
  | { readonly t: "connecting"; readonly conn: Promise<ClientHttp2Session> }
  | { readonly t: "ready"; readonly conn: ClientHttp2Session; readonly streamCount: () => number; registerRequest: (stream: ClientHttp2Stream) => void };

/** The fields and methods of a manager that the trace reads or wraps. */
interface ManagerInternals {
  readonly s: ManagerState;
  readonly verifying: Promise<void> | undefined;
  state: () => string;
  abort: (reason?: Error) => void;
  gotoReady: () => Promise<unknown>;
  setState: (state: ManagerState) => void;
  verify: (state: ManagerState) => Promise<void>;
}

/** The trace of one manager. */
interface ManagerTrace {
  readonly recorder: TraceRecorder;
  /** True while a call or an event that the trace recorded changes the state. */
  known: boolean;
  /** True after `abort()` stopped the connect of the manager, until that connect ends. */
  aborted: boolean;
}

/** The trace of each manager of this test file. The replay gate replays them after the tests of the file. */
const traces: ManagerTrace[] = [];

/** This function gives the event of an error of a ready session. */
function endOf(error: Error): string {
  if (error.message.includes("PING timed out")) return "timer.ping-timeout";
  return error.message.includes("received GOAWAY without any open streams") ? "rx.goaway" : "socket.error";
}

/**
 * This function records the transitions of each `Http2SessionManager` of this process. A transport of connect-node on
 * HTTP/2 has one manager. The function wraps the methods of the class, and it gives a function that restores them. A
 * session that a GOAWAY or a new connect replaced has no more events in the trace.
 */
export function traceSessionManagers(): () => void {
  const manager = Http2SessionManager.prototype as unknown as ManagerInternals;
  const { abort, gotoReady, setState, verify } = manager;
  const byManager = new WeakMap<ManagerInternals, ManagerTrace>();

  const traceOf = (of: ManagerInternals): ManagerTrace => {
    const old = byManager.get(of);
    if (old !== undefined) return old;
    const recorder = recordTrace({ instance: `connect-node ${String(traces.length + 1)}`, machine: SESSION_MANAGER.id, view: {}, start: of.state() });
    const trace: ManagerTrace = { recorder, known: false, aborted: false };
    byManager.set(of, trace);
    traces.push(trace);
    return trace;
  };

  /** This function records the event `on`, starts `act`, and records the state after it. */
  const step = <T>(of: ManagerInternals, on: string, act: () => T): T => {
    const trace = traceOf(of);
    trace.recorder.event(on, "cause");
    trace.known = true;
    try {
      return act();
    } finally {
      trace.known = false;
      trace.recorder.change(of.state());
    }
  };

  /** This function records the streams and the end of the ready session `ready`, while it is the session of the manager. */
  const watchReady = (of: ManagerInternals, ready: Extract<ManagerState, { t: "ready" }>): void => {
    const trace = traceOf(of);
    const cause = (on: string): void => {
      if (of.s !== ready) return;
      trace.recorder.event(on, "cause");
      trace.known = true;
    };
    ready.conn.prependListener("error", (error: Error) => cause(endOf(error)));
    ready.conn.prependListener("close", () => cause("socket.close"));
    ready.conn.prependListener("goaway", (code: number) => {
      // With NO_ERROR and no stream, the manager destroys the session. The error of that destroy is the event.
      if (of.s === ready && (code !== 0 || ready.streamCount() > 0)) trace.recorder.event("rx.goaway", "cause");
    });
    const register = ready.registerRequest;
    ready.registerRequest = (stream): void => {
      const seen = of.s === ready;
      if (seen) step(of, "stream.open", () => register.call(ready, stream));
      else register.call(ready, stream);
      stream.once("close", () => {
        if (of.s === ready) step(of, "stream.close", () => undefined);
      });
    };
  };

  manager.gotoReady = function (this: ManagerInternals): Promise<unknown> {
    return step(this, "app.request", () => gotoReady.call(this));
  };
  manager.abort = function (this: ManagerInternals, reason): void {
    traceOf(this).aborted = this.s.t === "connecting";
    step(this, "app.abort", () => abort.call(this, reason));
  };
  manager.setState = function (this: ManagerInternals, next): void {
    const trace = traceOf(this);
    if (next.t === "connecting") {
      // These callbacks are before those of the manager, thus the cause comes before the change.
      next.conn.then(
        () => trace.recorder.event("socket.connect", "cause"),
        (error: Error) => {
          const timeout = error.message.includes("connection establishment timed out");
          trace.recorder.event(trace.aborted ? "connect.aborted" : timeout ? "timer.connect" : "connect.error", "cause");
          trace.aborted = false;
        },
      );
    }
    if (!trace.known) {
      if (next.t === "connecting") trace.recorder.event(this.verifying === undefined ? "app.request" : "verify.failed", "cause");
      // Only the idle timer ends a ready session with no event of the session.
      else if (this.s.t === "ready") trace.recorder.event("timer.idle", "cause");
    }
    setState.call(this, next);
    trace.known = false;
    trace.recorder.change(this.state());
    if (next.t === "ready") watchReady(this, next);
  };
  manager.verify = function (this: ManagerInternals, state): Promise<void> {
    const first = this.verifying === undefined;
    const done = verify.call(this, state);
    if (first) {
      const trace = traceOf(this);
      void done.then(() => {
        if (this.s !== state) return;
        trace.recorder.event("rx.ping-ack", "cause");
        trace.recorder.change(this.state());
      });
    }
    return done;
  };
  return () => {
    Object.assign(manager, { abort, gotoReady, setState, verify });
  };
}

/** This function gives the transitions of each manager of this test file, in the order of the first requests. */
export const sessionTransitions = (): Transition[] => traces.flatMap(({ recorder }) => recorder.transitions());

/** This function replays the trace of each manager of this test file against its machine, and gives each disagreement. Then it forgets the traces. */
export function sessionProblems(): string[] {
  return replay(SESSION_MANAGER, traces.splice(0).flatMap(({ recorder }) => recorder.transitions()));
}
