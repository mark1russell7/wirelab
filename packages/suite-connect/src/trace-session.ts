// The traces of the HTTP/2 session managers of @connectrpc/connect-node for the replay gate of W11 (replay-gate.test-setup.ts).
import type { ClientHttp2Session, ClientHttp2Stream } from "node:http2";
import { Http2SessionManager } from "@connectrpc/connect-node";
import { recordTrace, replay, type TraceRecorder, type Transition } from "@mark1russell7/algebra/replay";
import { CONNECT_NODE_SESSION } from "@mark1russell7/machines";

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
    const recorder = recordTrace({ instance: `connect-node ${String(traces.length + 1)}`, machine: CONNECT_NODE_SESSION.id, view: {}, start: of.state() });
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

/** This function replays the trace of each manager of this test file against the document `connect-node-session` of `@mark1russell7/machines`, and gives each disagreement. Then it forgets the traces. */
export function sessionProblems(): string[] {
  return replay(CONNECT_NODE_SESSION, traces.splice(0).flatMap(({ recorder }) => recorder.transitions()));
}
