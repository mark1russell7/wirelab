/**
 * The client of one check in its own process or its own page. An uncaught error of the client stops the worker of a
 * test, thus the checks of such faults start the client apart from the test.
 */
import { Fetch, NodeXHR, Socket, type TransportCtor } from "engine.io-client";

/** The kind of an event of the client. */
export type EventKind = "open" | "message" | "close" | "error" | "upgrading" | "upgrade" | "upgradeError";

/** One event of the client. */
export interface SessionEvent {
  /** The time of the event in ms after the start of the client. */
  readonly at: number;
  readonly kind: EventKind;
  /** The reason of a close, the text of an error, the text of a message, or the name of a transport. */
  readonly detail: string;
}

/** One uncaught error of the process or the page of a client. */
export interface UncaughtError {
  /** The time of the error in ms after the start of the client. */
  readonly at: number;
  /** The event of the error: `uncaughtException` or `unhandledRejection`. A page has the same two names. */
  readonly origin: string;
  readonly name: string;
  readonly message: string;
}

/** The records of a client in its own process or page. */
export interface ChildRecords {
  /** The events of the client, in order. */
  readonly events: readonly SessionEvent[];
  /** The uncaught errors, in order. */
  readonly uncaught: readonly UncaughtError[];
  /** The value of `readyState` of the client at the end. */
  readonly readyState: string;
}

/** The report of a client in its own process or page. */
export interface ChildReport extends ChildRecords {
  /** The exit code of the process. A page has no exit code. */
  readonly code: number | null;
  /** The text of the error output of the process. */
  readonly stderr: string;
}

/** The times of a client in its own process or page. */
export interface ChildTimes {
  /** The time in ms from the start of the client to the report. The default is 5000 ms. */
  readonly limitMs?: number;
  /** The time in ms from the first error, close or uncaught error to the report. The default is 1000 ms. */
  readonly settleMs?: number;
}

/** The settings of a client in its own process or page. */
export interface ChildSettings {
  /** The URL of the scripted server. */
  readonly url: string;
  /** The transport of the client: `Fetch`, or another name for the transport on `XMLHttpRequest`. */
  readonly transport: string;
  readonly limitMs: number;
  readonly settleMs: number;
}

/** The transports of the client by name. In a page, `NodeXHR` is the transport of the browser. */
const implementations: Readonly<Record<string, TransportCtor>> = { NodeXHR, XHR: NodeXHR, Fetch };

/**
 * This function starts the client of a check. It records each event of the client and each uncaught error that the
 * caller gives to the result. It calls `report` one time: at the limit, or at the settle time after the first error,
 * close or uncaught error.
 */
export function startChildClient(settings: ChildSettings, report: (records: ChildRecords) => void): (origin: string, error: unknown) => void {
  const implementation = implementations[settings.transport];
  if (implementation === undefined) throw new RangeError(`The transport is ${settings.transport}. The transports are ${Object.keys(implementations).join(", ")}.`);
  const start = performance.now();
  const at = (): number => Math.round(performance.now() - start);
  const events: SessionEvent[] = [];
  const uncaught: UncaughtError[] = [];
  let reported = false;
  let settling = false;
  let socket: Socket | undefined;
  const finish = (): void => {
    if (reported) return;
    reported = true;
    report({ events, uncaught, readyState: socket?.readyState ?? "none" });
  };
  const settle = (): void => {
    if (settling) return;
    settling = true;
    setTimeout(finish, settings.settleMs);
  };
  setTimeout(finish, settings.limitMs);
  // The client starts in a later task. Thus the caller has its listeners of uncaught errors before the client starts.
  setTimeout(() => {
    socket = new Socket(settings.url, { transports: [implementation], upgrade: false });
    socket.on("open", () => events.push({ at: at(), kind: "open", detail: "" }));
    socket.on("message", (data: unknown) => events.push({ at: at(), kind: "message", detail: typeof data === "string" ? data : "binary" }));
    socket.on("error", (error: string | Error) => {
      events.push({ at: at(), kind: "error", detail: typeof error === "string" ? error : error.message });
      settle();
    });
    socket.on("close", (reason: string) => {
      events.push({ at: at(), kind: "close", detail: reason });
      settle();
    });
  }, 0);
  return (origin, error) => {
    const known = error instanceof Error ? error : new Error(String(error));
    uncaught.push({ at: at(), origin, name: known.name, message: known.message });
    settle();
  };
}
