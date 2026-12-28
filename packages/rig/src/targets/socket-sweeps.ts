/**
 * The sweeps of the socket clients of the rig: one case of a class for each client of `socket-callers.ts`. The classes
 * are C004 (a timer after the close), C005 (a connection after the close), C013 (an event after the close), C043 (a
 * falsy message) and C048 (the target of the WebSocket request).
 */
import { createHook } from "node:async_hooks";
import { socketCallers, startSocketPeer, type SocketCaller, type SocketPeer } from "./socket-callers.ts";
import { falsyName, sweepTarget, jsonText, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { tick, until, waitAtMost } from "./until.ts";

/** The path of the URL that the app gives to each client. */
const PATH = "/base/x";

/** The time in ms in which a client opens its session or gets a message. */
const OPEN_MS = 4_000;

/** The time in ms after `close()` in which each connection ends. */
const END_MS = 1_500;

/** The time in ms after the end in which no connection opens and no event comes. It is longer than the wait of a late peer. */
const LATE_MS = 250;

/** The last message of each exchange. It tells that each message before it had its time. */
const END = "end";

/** This function sends `values` and then `END` to the client of `caller`. It gives the text of each value that the app gets. */
export async function receivedTexts(caller: SocketCaller, values: readonly unknown[]): Promise<readonly string[]> {
  const peer = await startSocketPeer(caller);
  const items: unknown[] = [];
  const close = caller.open(`${peer.origin}${PATH}`, { opened: () => undefined, item: (value) => items.push(value) });
  try {
    await peer.sendAll([...values, END]);
    await until("the last message", () => items.includes(END), OPEN_MS);
    return items.map(jsonText);
  } finally {
    await close();
    await peer.close();
  }
}

/** The falsy values of a message, by the type of the messages of a client. */
const FALSY = { text: [""], json: ["", 0, false, null] } as const;

/** The targets of C043: each client gives each falsy message to the app. */
export const falsyMessageTargets: readonly ValueTarget[] = socketCallers.map((caller) =>
  sweepTarget(caller.package, "falsy-messages", [
    { dims: { slot: "event data" }, detail: "control: the message a", control: true, expected: [jsonText("a"), jsonText(END)], call: () => receivedTexts(caller, ["a"]) },
    ...FALSY[caller.carries].map(
      (value): SweepCase => ({
        dims: { slot: "event data", value: falsyName(value) },
        detail: `the message ${falsyName(value)}`,
        expected: [jsonText(value), jsonText(END)],
        call: () => receivedTexts(caller, [value]),
      }),
    ),
  ]),
);

/** The phase in which the app closes a client: the peer has not answered the handshake, or the session is open. */
type ClosePhase = "connecting" | "open";

/** The timers that a session started and that keep the process alive. */
export interface TimerLedger {
  active(): number;
  stop(): void;
}

/**
 * This function counts the timers that start after this call. The hook sees each `Timeout` of Node.js, also the timers
 * of a client that kept its own reference to `setTimeout`. A timer with `unref()` does not count.
 */
export function watchTimers(): TimerLedger {
  const timers = new Map<number, NodeJS.Timeout>();
  const hook = createHook({
    init: (id, type, _trigger, resource) => {
      if (type === "Timeout") timers.set(id, resource as NodeJS.Timeout);
    },
    destroy: (id) => timers.delete(id),
  }).enable();
  return { active: () => [...timers.values()].filter((timer) => timer.hasRef()).length, stop: () => hook.disable() };
}

/** What a session leaves after its close. */
export interface SessionEnd {
  /** The connections that stay open after `END_MS`. */
  readonly open: number;
  /** The connections that open after the close. */
  readonly later: number;
  /** The count of the open events after the close. */
  readonly opened: number;
  /** The timers that stay after `END_MS`. */
  readonly timers: number;
}

/** One started session of a client, in the phase in which the app closes it. */
interface StartedSession {
  readonly peer: SocketPeer;
  /** This function closes the client. */
  close(): Promise<unknown>;
  /** The count of the open events of the client. */
  opened(): number;
}

/** This function starts a session of `caller` and waits for the phase `phase`. */
async function startSession(caller: SocketCaller, phase: ClosePhase): Promise<StartedSession> {
  const peer = await startSocketPeer(caller, phase === "open" ? "accept" : "late");
  let opened = 0;
  let items = 0;
  const close = caller.open(`${peer.origin}${PATH}`, { opened: () => (opened += 1), item: () => (items += 1) });
  if (phase === "open") {
    await peer.sendAll([END]);
    await until("the first message", () => items > 0, OPEN_MS);
  } else await until("the request of the handshake", () => peer.targets.length > 0, OPEN_MS);
  return { peer, close: () => Promise.resolve(close()), opened: () => opened };
}

/** This function opens a session of `caller`, closes it in the phase `phase`, and gives what stays. */
export async function sessionEnd(caller: SocketCaller, phase: ClosePhase): Promise<SessionEnd> {
  const ledger = watchTimers();
  try {
    const { peer, close, opened } = await startSession(caller, phase);
    const [accepted, events] = [peer.accepted(), opened()];
    const closed = close();
    await waitAtMost(() => peer.open() === 0, END_MS);
    await tick(LATE_MS);
    // A timer leaves the ledger after its callback. In the next turn of the event loop, the timer of the last wait is gone.
    await new Promise((resolve) => setImmediate(resolve));
    const end = { open: peer.open(), later: peer.accepted() - accepted, opened: opened() - events, timers: ledger.active() };
    // A peer that ends its connections settles the close of a client that waits for them.
    await peer.close();
    await closed;
    return end;
  } finally {
    ledger.stop();
  }
}

/** This function gives one case for each phase. `read` gives the values of the class. */
const closeCases = (caller: SocketCaller, phases: readonly ClosePhase[], dims: (phase: ClosePhase) => Readonly<Record<string, string>>, expected: readonly string[], read: (end: SessionEnd) => readonly string[]): SweepCase[] =>
  phases.map((phase) => ({ dims: dims(phase), detail: `${phase} | the app closes the client`, expected, call: async () => read(await sessionEnd(caller, phase)) }));

/** The control of each close target: the client has a session before the close, so the close has something to end. */
const sessionControl = (caller: SocketCaller): SweepCase => ({
  detail: "control: the client has a connection before the close",
  control: true,
  expected: ["connected"],
  call: async () => {
    const { peer, close } = await startSession(caller, "open");
    const connected = peer.open() > 0;
    const closed = close();
    await peer.close();
    await closed;
    return [connected ? "connected" : "not connected"];
  },
});

/** The targets of C005: after the close, no connection of the client is open and no connection opens. */
export const sessionCloseTargets: readonly ValueTarget[] = socketCallers.map((caller) =>
  sweepTarget(caller.package, "session-close", [
    sessionControl(caller),
    ...closeCases(caller, ["connecting", "open"], (phase) => ({ phase }), ["connections open 0", "connections later 0"], (end) => [
      `connections open ${String(end.open)}`,
      `connections later ${String(end.later)}`,
    ]),
  ]),
);

/**
 * The targets of C004: after the close, no timer of the client is active. The cases count the timers of the process, so
 * they do not run beside other cases. `sockjs-client` is not here: its timer of F0098 ends after approximately 600 ms, and
 * `drain-sockjs-client.ts` gives it a longer time.
 */
export const sessionTimerTargets: readonly ValueTarget[] = socketCallers
  .filter((caller) => caller.package !== "sockjs-client")
  .map((caller) =>
    sweepTarget(caller.package, "session-timers", [
      sessionControl(caller),
      ...closeCases(caller, ["connecting", "open"], (phase) => ({ phase, trigger: "close()" }), ["timers 0"], (end) => [`timers ${String(end.timers)}`]),
    ]),
  );

/**
 * The targets of C013: a close before the peer answers the handshake gives no open event. `graphql-ws` is not here: its
 * `dispose()` waits for the connect and then closes the socket, so its event `connected` is correct.
 */
export const earlyCloseTargets: readonly ValueTarget[] = socketCallers
  .filter((caller) => caller.package !== "graphql-ws")
  .map((caller) =>
    sweepTarget(caller.package, "early-close", [
      sessionControl(caller),
      ...closeCases(caller, ["connecting"], () => ({ call: "close", phase: "connecting" }), ["open events 0"], (end) => [`open events ${String(end.opened)}`]),
    ]),
  );

/** This function gives the path and the parameter `a` of the WebSocket request for the URL `PATH` with `query`. */
async function requestTarget(caller: SocketCaller, query: string): Promise<readonly string[]> {
  const peer = await startSocketPeer(caller);
  const close = caller.open(`${peer.origin}${PATH}${query}`, { opened: () => undefined, item: () => undefined });
  try {
    await until("the request of the handshake", () => peer.targets.length > 0, OPEN_MS);
    return targetValues(peer.targets[0] ?? "", query !== "");
  } finally {
    await close();
    await peer.close();
  }
}

/** This function gives the path of the request target `target`, and its parameter `a` when `query` is true. */
export function targetValues(target: string, query: boolean): readonly string[] {
  const { pathname, searchParams } = new URL(target, "http://peer.invalid");
  return [`path ${pathname}`, ...(query ? [`a ${jsonText(searchParams.get("a"))}`] : [])];
}

/** The targets of C048: the WebSocket request has the path and the query of the URL of the app. */
export const socketUrlTargets: readonly ValueTarget[] = socketCallers.flatMap((caller) => {
  const { target, query = false } = caller;
  if (target === undefined) return [];
  const plain = targetValues(target(PATH, ""), false);
  return [
    sweepTarget(caller.package, "request-target", [
      // The path is the control of a client with a query. A client with no query has its session as the control.
      ...(query ? [] : [sessionControl(caller)]),
      { detail: "a URL with a path", expected: plain, control: query, call: () => requestTarget(caller, "") },
      ...(query
        ? [
            { dims: { derived: "query" }, detail: "a query with an escape", expected: [...plain, `a ${jsonText("1 2")}`], call: () => requestTarget(caller, "?a=1%202") },
            { dims: { derived: "query", url: "second ? in query" }, detail: "a query with a second ?", expected: [...plain, `a ${jsonText("1?b=2")}`], call: () => requestTarget(caller, "?a=1?b=2") },
          ]
        : []),
    ]),
  ];
});
