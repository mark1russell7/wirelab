/**
 * The targets of C044. A client uses a number from the peer or the app with no range or NaN check. Each case starts a
 * client on the fake clock of C045. The case reads the delay of each timer or the order of a rank. Thus no verdict
 * depends on the wall time. Each case has the input of a public finding of the class.
 */
import { setTimeout as delay, setImmediate as turn } from "node:timers/promises";
import { Socket as EngineSocket } from "engine.io-client";
import { Manager } from "socket.io-client";
import { createClient, custom, fallback } from "viem";
import { WebSocketServer } from "ws";
import { outcomeOf } from "../outcome.ts";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { BRANCH_DRAWS, CLOCK_MS, SOCKET_IO_MAX_MS, backoffLine, fakeClock, fixedDraws, turns } from "./retry-timing.ts";
import { SOCKET_IO } from "./socket-io.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The time in milliseconds that a case waits for a client to open its session. The verdict does not use this time. */
const WINDOW_MS = 3_000;

/** The field of a case: a value of the dimension `field` of C044. */
type Field = "ping interval + timeout" | "backoff attempt" | "latency score";

/** The bad value of a case: a value of the dimension `badValue` of C044. */
type BadValue = "0" | "2^31-1" | "Infinity";

/** The fields of one case of C044. A bad case gives the input of the finding. A control gives an input that works. */
interface NumberCase {
  readonly field: Field;
  /** The source of the number: a value of the dimension `source` of C044. */
  readonly source?: "peer";
  /** The bad value of a bad case. A control has no bad value. */
  readonly badValue?: BadValue;
  readonly what: string;
  readonly expected: readonly string[];
  readonly run: () => Promise<readonly string[]>;
}

/** This function gives the cell of a case: its field, and its source when it has one. */
const cellOf = (one: Pick<NumberCase, "field" | "source">): string => (one.source === undefined ? one.field : `${one.field} | ${one.source}`);

/** This function makes one case of C044. Its detail starts with the cell of the case. A case with a bad value is a bad case. */
function numberCase(one: NumberCase): ValueCase {
  return {
    dims: {
      field: one.field,
      ...(one.source === undefined ? {} : { source: one.source }),
      ...(one.badValue === undefined ? {} : { badValue: one.badValue }),
    },
    detail: `${cellOf(one)} | ${one.what}`,
    ...(one.badValue === undefined ? { control: true } : {}),
    expected: one.expected,
    run: () => outcomeOf(one.run, LIMIT_MS),
  };
}

/** The longest delay of a timer of Node and of the browsers: 2^31-1 ms. A longer delay starts the timer at once. */
export const TIMER_MAX_MS = 2_147_483_647;

/** The `pingInterval` of the handshake of each Engine.IO case, in milliseconds. */
const PING_INTERVAL_MS = 25_000;

/** The `pingTimeout` of the handshake of the Engine.IO control, in milliseconds: the default of the server. */
const PING_TIMEOUT_MS = 20_000;

/** This function gives the line of one timer of the client after a handshake with `pingInterval` and `pingTimeout`. */
export function heartbeatLine(pingInterval: number, pingTimeout: number, ms: number): string {
  return `pingInterval ${String(pingInterval)} + pingTimeout ${String(pingTimeout)}: a timer of ${String(ms)} ms`;
}

/** This function gives the line of one timer of the bad case. A delay from 0 to `TIMER_MAX_MS` has the same line. */
export function boundedHeartbeatLine(pingInterval: number, pingTimeout: number, ms: number): string {
  if (ms < 0 || ms > TIMER_MAX_MS) return heartbeatLine(pingInterval, pingTimeout, ms);
  return `pingInterval ${String(pingInterval)} + pingTimeout ${String(pingTimeout)}: a timer of at most ${String(TIMER_MAX_MS)} ms`;
}

/**
 * This function starts an Engine.IO 4 peer on WebSocket and a client of `engine.io-client` on a fake clock. The peer
 * sends a handshake with `pingInterval` and `pingTimeout`. The function gives the line of each timer that the client
 * starts from the handshake. With `bounded`, a line tells only if the delay is in the range of a timer.
 */
export async function heartbeatLines(pingInterval: number, pingTimeout: number, bounded: boolean): Promise<string[]> {
  const handshake = `0${JSON.stringify({ sid: "rig", upgrades: [], pingInterval, pingTimeout, maxPayload: 1_000_000 })}`;
  const server = new WebSocketServer(peerListen());
  server.on("connection", (socket) => {
    socket.send(handshake);
  });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  // The client binds the timers of the clock when it starts. Thus the fake clock starts first.
  const clock = fakeClock(false);
  let client: EngineSocket | undefined;
  try {
    const socket = new EngineSocket(`http://${peerAddressOf(server).authority}`, { transports: ["websocket"] });
    client = socket;
    let fromHandshake = -1;
    const opened = new Promise<boolean>((resolve) => {
      socket.on("handshake", () => {
        fromHandshake = clock.delays.length;
      });
      socket.on("open", () => resolve(true));
      socket.on("close", () => resolve(false));
    });
    // The real timer of `node:timers/promises` ends a wait for a session that does not open.
    if (!(await Promise.race([opened, delay(WINDOW_MS, false)])) || fromHandshake < 0) throw new Error("The client did not open its session.");
    // The client starts its heartbeat timer after the event `open`, in the same turn.
    await turn();
    const line = bounded ? boundedHeartbeatLine : heartbeatLine;
    return clock.delays.slice(fromHandshake).map((ms) => line(pingInterval, pingTimeout, ms));
  } finally {
    client?.close();
    clock.restore();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * The target `engine.io-client/heartbeat-delay`. `engine.io-client` 6.6.8 starts its heartbeat timer with the sum of
 * `pingInterval` and `pingTimeout` from the server. A sum above 2^31-1 ms starts the timer at once (F0028).
 */
export const engineIoHeartbeatTarget: ValueTarget = {
  id: "engine.io-client/heartbeat-delay",
  package: "engine.io-client",
  version: "6.6.8",
  cases: [
    numberCase({
      field: "ping interval + timeout",
      source: "peer",
      what: `pingInterval ${String(PING_INTERVAL_MS)} and pingTimeout ${String(PING_TIMEOUT_MS)} in the handshake`,
      expected: [heartbeatLine(PING_INTERVAL_MS, PING_TIMEOUT_MS, PING_INTERVAL_MS + PING_TIMEOUT_MS)],
      run: () => heartbeatLines(PING_INTERVAL_MS, PING_TIMEOUT_MS, false),
    }),
    numberCase({
      field: "ping interval + timeout",
      source: "peer",
      badValue: "2^31-1",
      what: `pingInterval ${String(PING_INTERVAL_MS)} and pingTimeout ${String(TIMER_MAX_MS)} in the handshake`,
      expected: [boundedHeartbeatLine(PING_INTERVAL_MS, TIMER_MAX_MS, 0)],
      run: () => heartbeatLines(PING_INTERVAL_MS, TIMER_MAX_MS, true),
    }),
  ],
};

/** The private parts of a manager of `socket.io-client` that the reconnect cases use. The repro of the fix sets `attempts` too. */
interface Reconnecting {
  readonly backoff: { attempts: number };
  reconnect(): unknown;
}

/**
 * This function makes a manager of `socket.io-client` with the default options and no connection, for each reconnect
 * from `first`. The backoff of each manager has the count of tries before that reconnect. The function gives the
 * delay of the reconnect timer of each manager, with the draws `BRANCH_DRAWS` on a fake clock.
 */
export function reconnectLines(first: number, count: number): string[] {
  const restoreRandom = fixedDraws(BRANCH_DRAWS);
  // The manager binds the timers of the clock when it starts. Thus the fake clock starts first.
  const clock = fakeClock(false);
  const lines: string[] = [];
  try {
    for (let attempt = first; attempt < first + count; attempt += 1) {
      const manager = new Manager("http://peer.invalid", { autoConnect: false });
      const inner = manager as unknown as Reconnecting;
      inner.backoff.attempts = attempt - 1;
      const before = clock.delays.length;
      inner.reconnect();
      // This call stops the reconnects. Thus a timer of 0 ms ends with no connection.
      manager.reconnection(false);
      const ms = clock.delays[before];
      if (ms === undefined || clock.delays.length !== before + 1) throw new Error(`The reconnect ${String(attempt)} did not start one timer.`);
      lines.push(backoffLine(attempt, ms));
    }
    return lines;
  } finally {
    clock.restore();
    restoreRandom();
  }
}

/** This function gives the lines of a correct manager from the reconnect `first`: each delay is the longest delay. */
const reconnectOk = (first: number, count: number): string[] => Array.from({ length: count }, (_, index) => backoffLine(first + index, SOCKET_IO_MAX_MS));

/**
 * The target `socket.io-client/reconnect-delay`. From the try 5, each reconnect timer of the default backoff waits
 * 5000 ms. At the try 1016, `1000 * 2 ** 1015` is `Infinity`. Then the jitter gives NaN. Thus the timer of
 * `socket.io-client` 4.8.4 waits 0 ms for each draw with an even digit (F0063).
 */
export const socketIoReconnectTarget: ValueTarget = {
  id: "socket.io-client/reconnect-delay",
  ...SOCKET_IO,
  cases: [
    numberCase({
      field: "backoff attempt",
      what: "the reconnects 5 to 14",
      expected: reconnectOk(5, 10),
      run: () => Promise.resolve(reconnectLines(5, 10)),
    }),
    numberCase({
      field: "backoff attempt",
      badValue: "Infinity",
      what: "the reconnects 1016 to 1025",
      expected: reconnectOk(1016, 10),
      run: () => Promise.resolve(reconnectLines(1016, 10)),
    }),
  ],
};

/** The interval of the rank of the viem cases, in milliseconds. The fake clock does not move, so the second round does not start. */
export const RANK_INTERVAL_MS = 60_000;

/** The clock of a viem case. `frozen`: each ping takes 0 ms. `moving`: each read of the clock is 1 ms after the last read. */
export type RankClock = "frozen" | "moving";

/** This function gives the lines of a rank: the pings of round 1, and the first transport of a call. */
export function rankResult(failingPings: number, workingPings: number, first: string): string[] {
  return [`round 1: ${String(failingPings)} ping of the failing transport, ${String(workingPings)} ping of the working transport`, `eth_chainId goes first to the ${first}`];
}

/** One request of a transport of the viem cases. */
interface RpcRequest {
  readonly method: string;
}

/**
 * This function makes a client of `viem` with `fallback()` and `rank` on a fake clock. The first transport fails each
 * request, and the second answers. After the first round of the rank, the client sends `eth_chainId`. The function
 * gives the lines of the rank.
 */
export async function rankLines(kind: RankClock): Promise<string[]> {
  const clock = fakeClock(false);
  if (kind === "moving") {
    let reads = 0;
    Date.now = () => {
      reads += 1;
      return CLOCK_MS + reads;
    };
  }
  const pings = { failing: 0, working: 0 };
  const calls: string[] = [];
  try {
    const failing = custom({
      request: ({ method }: RpcRequest): Promise<unknown> => {
        if (method === "net_listening") pings.failing += 1;
        else calls.push("failing transport");
        return Promise.reject(new Error("The node is down."));
      },
    });
    const working = custom({
      request: ({ method }: RpcRequest): Promise<unknown> => {
        if (method === "net_listening") pings.working += 1;
        else calls.push("working transport");
        return Promise.resolve(method === "net_listening" ? true : "0x1");
      },
    });
    const client = createClient({ transport: fallback([failing, working], { rank: { interval: RANK_INTERVAL_MS, sampleCount: 1 } }) });
    // At the end of a round, the rank waits `RANK_INTERVAL_MS` on the fake clock.
    if (!(await turns(() => clock.delays.includes(RANK_INTERVAL_MS)))) throw new Error("The rank did not end its first round.");
    await client.request({ method: "eth_chainId" });
    return rankResult(pings.failing, pings.working, calls[0] ?? "no transport");
  } finally {
    clock.restore();
  }
}

/** The lines of a correct rank: after the first round, the working transport is first. */
const rankOk: readonly string[] = rankResult(1, 1, "working transport");

/**
 * The target `viem/fallback-rank`. The rank of `fallback()` gives each transport the latency score
 * `1 - meanLatency / maxLatency`. In `viem` 2.58.0, a score is NaN when each ping takes 0 ms. Then the sort keeps a
 * failing transport first (F0158).
 */
export const viemFallbackRankTarget: ValueTarget = {
  id: "viem/fallback-rank",
  package: "viem",
  version: "2.58.0",
  cases: [
    numberCase({
      field: "latency score",
      source: "peer",
      what: "each ping takes 1 ms or more on a clock that moves",
      expected: rankOk,
      run: () => rankLines("moving"),
    }),
    numberCase({
      field: "latency score",
      source: "peer",
      badValue: "0",
      what: "each ping takes 0 ms on a clock that does not move",
      expected: rankOk,
      run: () => rankLines("frozen"),
    }),
  ],
};

/** Each target of C044, in the order of the report. */
export const numberRangeTargets: readonly ValueTarget[] = [engineIoHeartbeatTarget, socketIoReconnectTarget, viemFallbackRankTarget];
