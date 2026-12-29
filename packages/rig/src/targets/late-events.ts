/**
 * The targets of C011: an event or a timer of an old connection acts on the new connection. Each case opens a client on
 * sockets in memory, ends its first connection and opens a second one. The case gives the state of the second connection
 * after the late event or timer of the first.
 *
 * Each target also operates on a WebSocket peer on the route. There, the connection ledger of the peer ends the first
 * connection, and the case reads the second connection after the late event or timer. At the rung `kind`, a deletion of
 * the pod of the proxy ends the first connection of `pusher-js` in place of the ledger. The other targets end their
 * first connection with a call of the app, so they have no cut.
 */
import { HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { nextEvent, type ConnectionLedger } from "@mark1russell7/rigor-testkit/http";
import { webSocket } from "rxjs/webSocket";
import { outcomeOf } from "../outcome.ts";
import type { IpcVia } from "./ipc-read.ts";
import { NegotiateClient } from "./memory-hub.ts";
import { withMemoryPusher, withRoutePusher } from "./memory-pusher.ts";
import { CUT_CLOSE_LIMIT_MS, cutProxyPod, kindRouteOf } from "../kind/route.ts";
import { MemorySocket, memorySockets } from "./memory-socket.ts";
import { routeSockets, type RouteSocket } from "./route-socket.ts";
import type { ValueCase, ValueTarget } from "./target.ts";
import { tick, until } from "./until.ts";

/** The kind route of this process, or undefined off the rung `kind`. */
const kindRoute = kindRouteOf(process.env);

/** The time limit of each case, in milliseconds. At the rung `kind`, a client waits for a new pod after a cut. */
const LIMIT_MS = kindRoute === undefined ? 5_000 : 60_000;

/** The time limit of a connection after a cut, in milliseconds. */
const RECONNECT_MS = kindRoute === undefined ? 2_000 : 45_000;

/** The time limit of the close of a connection that the case ends, in milliseconds. The retry timer starts at the close. */
const CLOSE_MS = kindRoute === undefined ? 2_000 : CUT_CLOSE_LIMIT_MS;

/** The value of `readyState` of an open socket, in memory and on the route. */
const OPEN = 1;

/**
 * This function tells if the connection `side` of `ledger` is open. It reads the stream of the ledger for `limitMs`, and
 * gives false at the first end of the connection.
 */
async function stillOpen(ledger: ConnectionLedger, side: RouteSocket, limitMs = 100): Promise<boolean> {
  const end = await nextEvent(ledger.events(), (event) => event.kind === "end" && event.connection === side.connection, { limitMs });
  return end === undefined;
}

/** The late event or timer of a case. */
type Late = "error event" | "close event" | "ack timer" | "retry timer";

/** The action of the app that starts the second connection in a bad case. */
type Trigger = "unsubscribe and subscribe while connecting" | "stop() then start()" | "connect() during the retry wait";

/**
 * This function gives the case of `call`. A control has only the dimension `late`, because the catalog names only the
 * actions that let a late event act on the new connection.
 */
function lateCase(late: Late, trigger: Trigger | undefined, what: string, expected: readonly string[], call: () => Promise<readonly string[]>): ValueCase {
  return {
    dims: trigger === undefined ? { late } : { late, trigger },
    detail: `${late} | ${what}`,
    ...(trigger === undefined ? { control: true } : {}),
    expected,
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/** The state of the second connection when no late event acts on it. */
const SECOND_OPEN = ["values rig", "no end"];

/**
 * This function subscribes to a `webSocket` subject of `rxjs` on a peer of `via` that echoes each frame, and then
 * unsubscribes. With `whileConnecting`, the unsubscribe comes before the open, so the first socket fails later. A second
 * subscriber sends `rig` and gives the values it got and how it ended.
 *
 * On the route, the client class extends the `WebSocket` of the package `ws`, a usual class of `rxjs` in Node.js. The
 * `WebSocket` of Node.js 24 fires the `error` of the first socket in `close()`, before the second subscriber exists.
 */
async function rxjsResubscribe(whileConnecting: boolean, via: IpcVia): Promise<readonly string[]> {
  const echo = (socket: { deliver(data: string): void }, data: string): void => socket.deliver(data);
  const route = via === "wire" ? await routeSockets(echo, process.env, { client: "ws" }) : undefined;
  const { Socket, sockets } = route ?? memorySockets(echo);
  const subject = webSocket<string>({ url: "ws://peer.invalid/rx", WebSocketCtor: Socket as unknown as typeof WebSocket });
  const first = subject.subscribe({ error: () => undefined });
  if (!whileConnecting) await until("the open of the first socket", () => sockets[0]?.readyState === OPEN, 2_000);
  first.unsubscribe();
  const values: string[] = [];
  let end = "no end";
  const second = subject.subscribe({
    next: (value) => values.push(value),
    error: () => (end = "error"),
    complete: () => (end = "complete"),
  });
  try {
    subject.next("rig");
    await until("a value or an end", () => values.length > 0 || end !== "no end", 2_000);
    return [`values ${values.join(" ") || "none"}`, end];
  } finally {
    second.unsubscribe();
    await route?.close();
  }
}

/**
 * This function gives the target `rxjs/websocket-resubscribe` on a peer of `via`. The `onclose` handler of an old socket checks that the socket is current, so
 * a late close is the control. The `onerror` handler has no check, so a late error resets the new connection.
 */
export function rxjsResubscribeTargetOf(via: IpcVia): ValueTarget {
  return {
    id: "rxjs/websocket-resubscribe",
    package: "rxjs",
    version: "7.8.2",
    cases: [
      lateCase("close event", undefined, "unsubscribe and subscribe after the open", SECOND_OPEN, () => rxjsResubscribe(false, via)),
      lateCase("error event", "unsubscribe and subscribe while connecting", "unsubscribe and subscribe while connecting", SECOND_OPEN, () => rxjsResubscribe(true, via)),
    ],
  };
}

/** The target `rxjs/websocket-resubscribe` on sockets in memory. */
export const rxjsResubscribeTarget: ValueTarget = rxjsResubscribeTargetOf("memory");

/**
 * The part of the connection manager of `pusher-js` that holds the retry timer. A close sets the timer, and the timer
 * fires after one second. The case waits on the timer, not on a fixed time.
 */
interface PusherManager {
  readonly retryTimer: { isRunning(): boolean } | null;
}

/**
 * This function connects a `pusher-js` client on sockets in memory, and then the peer closes the first socket with the
 * code 1006. The client waits one second and connects again. With `connectDuringWait`, the app starts `connect()` in
 * that wait. The function gives the number of sockets and the state of the second socket.
 */
function pusherRetry(connectDuringWait: boolean): Promise<readonly string[]> {
  return withMemoryPusher(() => undefined, async (client, sockets) => {
    const manager = client.connection as unknown as PusherManager;
    await until("the first connection", () => client.connection.state === "connected");
    sockets[0]?.close(1006, "");
    await until("the retry timer", () => manager.retryTimer?.isRunning() === true);
    if (connectDuringWait) client.connect();
    // A fixed wait loses to a stall of the process: then the timer fires after the read, and the fault does not show.
    await until("the end of the retry timer", () => manager.retryTimer?.isRunning() !== true, 3_000);
    await until("the connection after the retry", () => client.connection.state === "connected");
    await tick(50);
    const second = sockets[1];
    return [`sockets ${String(sockets.length)}`, `socket 2 ${second?.readyState === MemorySocket.OPEN ? "open" : "closed"}`];
  });
}

/**
 * This function makes the steps of `pusherRetry` on a WebSocket peer on the route. The ledger resets the first
 * connection, so the client gets the code 1006. The function gives the number of connections of the peer. It also tells if
 * the second connection is open after the end of the retry timer.
 *
 * At the rung `kind`, a cut ends the first connection, and the client also gets the code 1006. No pod serves during
 * the retry wait of 1 s, so a try in the wait fails. After a failed try, the strategy of `pusher-js` waits 15 s.
 * A try that does not get to the peer is not a connection of the peer.
 */
function routePusherRetry(connectDuringWait: boolean): Promise<readonly string[]> {
  return withRoutePusher(() => undefined, async (client, route) => {
    const manager = client.connection as unknown as PusherManager;
    await until("the first connection", () => client.connection.state === "connected", 2_000);
    const first = route.peers[0];
    if (first === undefined) throw new Error("The peer has no first connection.");
    if (kindRoute === undefined) route.ledger.end(first.connection, "reset");
    else cutProxyPod(kindRoute);
    await until("the retry timer", () => manager.retryTimer?.isRunning() === true, CLOSE_MS);
    if (connectDuringWait) client.connect();
    await until("the end of the retry timer", () => manager.retryTimer?.isRunning() !== true, 3_000);
    await until("the connection after the retry", () => client.connection.state === "connected", RECONNECT_MS);
    const second = route.peers[1];
    const open = second !== undefined && (await stillOpen(route.ledger, second));
    return [`sockets ${String(route.peers.length)}`, `socket 2 ${open ? "open" : "closed"}`];
  });
}

/**
 * This function gives the target `pusher-js/retry-timer` on a peer of `via`. After a close, the client connects again
 * after one second. A call of `connect()` in that wait does not cancel the retry timer, so the timer closes the new
 * connection.
 */
export function pusherRetryTargetOf(via: IpcVia): ValueTarget {
  const run = via === "memory" ? pusherRetry : routePusherRetry;
  return {
    id: "pusher-js/retry-timer",
    package: "pusher-js",
    version: "8.6.0",
    cases: [
      lateCase("retry timer", undefined, "the retry connects", ["sockets 2", "socket 2 open"], () => run(false)),
      lateCase("retry timer", "connect() during the retry wait", "connect() during the retry wait", ["sockets 2", "socket 2 open"], () => run(true)),
    ],
  };
}

/** The target `pusher-js/retry-timer` on sockets in memory. */
export const pusherRetryTarget: ValueTarget = pusherRetryTargetOf("memory");

/** This function gives the number of Ack messages (type 8) in the frames of a socket. */
const ackCount = (frames: readonly string[] | undefined): number =>
  (frames ?? []).flatMap((frame) => frame.split("\x1e")).filter((message) => message.includes('"type":8')).length;

/**
 * This function starts a hub connection with stateful reconnect on a peer of `via`. The peer sends one invocation on
 * the first socket after the first ping, so the client starts its Ack timer of one second. The client sends the ping
 * after it makes its message buffer. An invocation before the buffer gets no sequence id (F0103). The app stops, waits `waitMs`, and starts again.
 * The function gives the number of Ack messages on the second socket, which gets no invocation.
 */
async function hubRestart(waitMs: number, via: IpcVia): Promise<readonly string[]> {
  const frames = new Map<unknown, string[]>();
  let firstSide: unknown;
  const peer = (socket: { deliver(data: string): void }, data: string): void => {
    const before = frames.get(socket) ?? [];
    frames.set(socket, [...before, data]);
    if (data.includes('"protocol"')) socket.deliver("{}\x1e");
    firstSide ??= socket;
    const firstPing = data.includes('"type":6') && !before.some((frame) => frame.includes('"type":6'));
    if (firstSide === socket && firstPing) socket.deliver(`${JSON.stringify({ type: 1, target: "rig", arguments: [] })}\x1e`);
  };
  const route = via === "wire" ? await routeSockets(peer) : undefined;
  const memory = route === undefined ? memorySockets(peer) : undefined;
  const Socket = route?.Socket ?? memory?.Socket;
  // The peer side of each connection: the socket in memory, or the peer side on the route.
  const sides = (): readonly unknown[] => route?.peers ?? memory?.sockets ?? [];
  // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
  const options = { transport: HttpTransportType.WebSockets, WebSocket: Socket, httpClient: new NegotiateClient() };
  const connection = new HubConnectionBuilder()
    .withUrl("http://peer.invalid/hub", options as IHttpConnectionOptions)
    .withStatefulReconnect()
    .configureLogging(LogLevel.None)
    .build();
  let received = false;
  connection.on("rig", () => (received = true));
  try {
    await connection.start();
    await until("the invocation", () => received, 2_000);
    await connection.stop();
    if (waitMs > 0) await tick(waitMs);
    await connection.start();
    await tick(1_200);
    const second = sides()[1];
    return [`acks on the new socket ${String(ackCount(second === undefined ? undefined : frames.get(second)))}`];
  } finally {
    await connection.stop();
    await route?.close();
  }
}

/**
 * This function gives the target `@microsoft/signalr/ack-timer` on a peer of `via`. A restart after the Ack timer of
 * the old connection is the control. A restart before it lets the old timer send its Ack on the new connection.
 */
export function hubAckTargetOf(via: IpcVia): ValueTarget {
  return {
    id: "@microsoft/signalr/ack-timer",
    package: "@microsoft/signalr",
    version: "11.0.0",
    cases: [
      lateCase("ack timer", undefined, "stop() and start() after the Ack timer", ["acks on the new socket 0"], () => hubRestart(1_200, via)),
      lateCase("ack timer", "stop() then start()", "stop() and start() before the Ack timer", ["acks on the new socket 0"], () => hubRestart(0, via)),
    ],
  };
}

/** The target `@microsoft/signalr/ack-timer` on sockets in memory. */
export const hubAckTarget: ValueTarget = hubAckTargetOf("memory");

/** The targets of C011, in the order of the report. */
export const lateEventTargets: readonly ValueTarget[] = [rxjsResubscribeTarget, pusherRetryTarget, hubAckTarget];

/** This function gives the targets of C011 on a WebSocket peer on the route, in the order of the report. */
export function wireLateEventTargets(): ValueTarget[] {
  return [rxjsResubscribeTargetOf("wire"), pusherRetryTargetOf("wire"), hubAckTargetOf("wire")];
}
