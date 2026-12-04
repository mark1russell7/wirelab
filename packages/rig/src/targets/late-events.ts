/**
 * The targets of C011: an event or a timer of an old connection acts on the new connection. Each case opens a client on
 * sockets in memory, ends its first connection and opens a second one. The case gives the state of the second connection
 * after the late event or timer of the first.
 */
import { HttpClient, HttpResponse, HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import pusherModule from "pusher-js";
import { webSocket } from "rxjs/webSocket";
import { outcomeOf } from "../outcome.ts";
import { MemorySocket, memorySockets } from "./memory-socket.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 5_000;

/** The late event or timer of a case. */
type Late = "error event" | "close event" | "ack timer" | "retry timer";

/** The action of the app that starts the second connection in a bad case. */
type Trigger = "unsubscribe and subscribe while connecting" | "stop() then start()" | "connect() during the retry wait";

/** This function gives a promise that settles after `ms` milliseconds. */
const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * This function waits until `done()` is true. A chain of timers can come before the state, and a stall of the process
 * can end a fixed wait first. When `limitMs` passes first, the function throws with `what`. Then the case gives an
 * error, not a value of a wrong state.
 */
async function until(what: string, done: () => boolean, limitMs = 1_000): Promise<void> {
  const end = Date.now() + limitMs;
  while (!done()) {
    if (Date.now() >= end) throw new Error(`The wait for ${what} passed its limit of ${String(limitMs)} ms.`);
    await tick(5);
  }
}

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
 * This function subscribes to a `webSocket` subject of `rxjs` on a socket in memory that echoes each frame, and then
 * unsubscribes. With `whileConnecting`, the unsubscribe comes before the open, so the first socket fails later. A second
 * subscriber sends `rig` and gives the values it got and how it ended.
 */
async function rxjsResubscribe(whileConnecting: boolean): Promise<readonly string[]> {
  const { Socket, sockets } = memorySockets((socket, data) => socket.deliver(data));
  const subject = webSocket<string>({ url: "ws://peer.invalid/rx", WebSocketCtor: Socket as unknown as typeof WebSocket });
  const first = subject.subscribe({ error: () => undefined });
  if (!whileConnecting) await until("the open of the first socket", () => sockets[0]?.readyState === MemorySocket.OPEN);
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
    await until("a value or an end", () => values.length > 0 || end !== "no end");
    return [`values ${values.join(" ") || "none"}`, end];
  } finally {
    second.unsubscribe();
  }
}

/**
 * The target `rxjs/websocket-resubscribe`. The `onclose` handler of an old socket checks that the socket is current, so
 * a late close is the control. The `onerror` handler has no check, so a late error resets the new connection.
 */
export const rxjsResubscribeTarget: ValueTarget = {
  id: "rxjs/websocket-resubscribe",
  package: "rxjs",
  version: "7.8.2",
  cases: [
    lateCase("close event", undefined, "unsubscribe and subscribe after the open", SECOND_OPEN, () => rxjsResubscribe(false)),
    lateCase("error event", "unsubscribe and subscribe while connecting", "unsubscribe and subscribe while connecting", SECOND_OPEN, () => rxjsResubscribe(true)),
  ],
};

/** The class `Pusher`. The CommonJS build gives it as the default export. */
const Pusher = pusherModule as unknown as typeof pusherModule.default;

/** The part of `Pusher.Runtime` that gives the `WebSocket` class of the transport `ws`. */
interface PusherRuntime {
  getWebSocketAPI(): unknown;
}

/**
 * The part of the connection manager of `pusher-js` that holds the retry timer. A close sets the timer, and the timer
 * fires after one second. The case waits on the timer, not on a fixed time.
 */
interface PusherManager {
  readonly retryTimer: { isRunning(): boolean } | null;
}

/** The handshake of the Pusher protocol 7 for the connection `n`. */
const pusherHandshake = (n: number): string =>
  JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: `${String(n)}.1`, activity_timeout: 120 }) });

/**
 * This function connects a `pusher-js` client on sockets in memory, and then the peer closes the first socket with the
 * code 1006. The client waits one second and connects again. With `connectDuringWait`, the app starts `connect()` in
 * that wait. The function gives the number of sockets and the state of the second socket.
 */
async function pusherRetry(connectDuringWait: boolean): Promise<readonly string[]> {
  const { Socket, sockets } = memorySockets(() => undefined);
  class Greeting extends Socket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols);
      this.deliver(pusherHandshake(sockets.length));
    }
  }
  // `Pusher.Runtime` is a public static of the class. The case sets its socket class, and puts the old one back at the end.
  const runtime = Pusher.Runtime as unknown as PusherRuntime;
  const original = runtime.getWebSocketAPI;
  runtime.getWebSocketAPI = () => Greeting;
  const client = new Pusher("rig-key", { cluster: "mt1", wsHost: "peer.invalid", forceTLS: false, enabledTransports: ["ws"], enableStats: false });
  const manager = client.connection as unknown as PusherManager;
  try {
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
  } finally {
    client.disconnect();
    runtime.getWebSocketAPI = original;
  }
}

/**
 * The target `pusher-js/retry-timer`. After a close, the client connects again after one second. A call of `connect()`
 * in that wait does not cancel the retry timer, so the timer closes the new connection.
 */
export const pusherRetryTarget: ValueTarget = {
  id: "pusher-js/retry-timer",
  package: "pusher-js",
  version: "8.6.0",
  cases: [
    lateCase("retry timer", undefined, "the retry connects", ["sockets 2", "socket 2 open"], () => pusherRetry(false)),
    lateCase("retry timer", "connect() during the retry wait", "connect() during the retry wait", ["sockets 2", "socket 2 open"], () => pusherRetry(true)),
  ],
};

/** An HTTP client for the hub connection that answers each negotiate with the WebSocket transport and stateful reconnect. */
class NegotiateClient extends HttpClient {
  override send(): Promise<HttpResponse> {
    const body = {
      negotiateVersion: 1,
      connectionId: "rig",
      connectionToken: "rig-token",
      availableTransports: [{ transport: "WebSockets", transferFormats: ["Text", "Binary"] }],
      useStatefulReconnect: true,
    };
    return Promise.resolve(new HttpResponse(200, "OK", JSON.stringify(body)));
  }
}

/** This function gives the number of Ack messages (type 8) in the frames of a socket. */
const ackCount = (frames: readonly string[] | undefined): number =>
  (frames ?? []).flatMap((frame) => frame.split("\x1e")).filter((message) => message.includes('"type":8')).length;

/**
 * This function starts a hub connection with stateful reconnect on sockets in memory. The peer sends one invocation on
 * the first socket, so the client starts its Ack timer of one second. The app stops, waits `waitMs`, and starts again.
 * The function gives the number of Ack messages on the second socket, which gets no invocation.
 */
async function hubRestart(waitMs: number): Promise<readonly string[]> {
  const frames = new Map<MemorySocket, string[]>();
  const { Socket, sockets } = memorySockets((socket, data) => {
    frames.set(socket, [...(frames.get(socket) ?? []), data]);
    if (!data.includes('"protocol"')) return;
    socket.deliver("{}\x1e");
    if (sockets[0] === socket) socket.deliver(`${JSON.stringify({ type: 1, target: "rig", arguments: [] })}\x1e`);
  });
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
    await until("the invocation", () => received);
    await connection.stop();
    if (waitMs > 0) await tick(waitMs);
    await connection.start();
    await tick(1_200);
    const second = sockets[1];
    return [`acks on the new socket ${String(ackCount(second === undefined ? undefined : frames.get(second)))}`];
  } finally {
    await connection.stop();
  }
}

/**
 * The target `@microsoft/signalr/ack-timer`. A restart after the Ack timer of the old connection is the control. A
 * restart before it lets the old timer send its Ack on the new connection.
 */
export const hubAckTarget: ValueTarget = {
  id: "@microsoft/signalr/ack-timer",
  package: "@microsoft/signalr",
  version: "11.0.0",
  cases: [
    lateCase("ack timer", undefined, "stop() and start() after the Ack timer", ["acks on the new socket 0"], () => hubRestart(1_200)),
    lateCase("ack timer", "stop() then start()", "stop() and start() before the Ack timer", ["acks on the new socket 0"], () => hubRestart(0)),
  ],
};

/** The targets of C011, in the order of the report. */
export const lateEventTargets: readonly ValueTarget[] = [rxjsResubscribeTarget, pusherRetryTarget, hubAckTarget];
