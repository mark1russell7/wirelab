/**
 * The targets of C045. The retry and backoff timing of a client is wrong. Each case starts a client on a fake clock or
 * with fixed random draws. The case reads the delays that the client schedules. Thus no verdict depends on the wall time.
 */
import { setImmediate } from "node:timers";
import { setImmediate as turn } from "node:timers/promises";
import { countOf } from "@mark1russell7/text";
import { PostgrestClient } from "@supabase/postgrest-js";
import ReconnectingWebSocket from "partysocket/ws";
import { Manager } from "socket.io-client";
import { outcomeOf } from "../outcome.ts";
import { PARTYSOCKET } from "./partysocket.ts";
import { SOCKET_IO } from "./socket-io.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/**
 * The most turns of the event loop that a case waits for a state. A turn is not a time, so a slow runner gives the
 * same result. The clients of the cases need fewer than 10 turns.
 */
const TURNS = 100;

/** The number of clients of a case: a value of the dimension `clients` of C045. */
type Clients = "1" | "100";

/** The input of a case: a value of the dimension `input` of C045. */
type Input = "no jitter option" | "abort during the delay" | "Retry-After seconds" | "Retry-After HTTP-date" | "huge Retry-After";

/** The fields of one case of C045. A bad case gives the input of the finding. A control gives an input that works. */
interface RetryCase {
  readonly clients: Clients;
  readonly input?: Input;
  /** The first parts of the detail: the cell of the case. */
  readonly cell: string;
  readonly what: string;
  readonly bad: boolean;
  readonly expected: readonly string[];
  readonly run: () => Promise<readonly string[]>;
}

/** This function makes one case of C045. Its detail starts with the cell of the case. */
function retryCase(one: RetryCase): ValueCase {
  return {
    dims: one.input === undefined ? { clients: one.clients } : { clients: one.clients, input: one.input },
    detail: `${one.cell} | ${one.what}`,
    ...(one.bad ? {} : { control: true }),
    expected: one.expected,
    run: () => outcomeOf(one.run, LIMIT_MS),
  };
}

/** This function waits for at most `most` turns of the event loop, until `done()` is true. It tells if `done()` is true. */
export async function turns(done: () => boolean, most: number = TURNS): Promise<boolean> {
  for (let one = 0; one < most && !done(); one += 1) await turn();
  return done();
}

/** The time of the fake clock: 2 December 2026, 12:00:00 UTC. */
export const CLOCK_MS: number = Date.UTC(2026, 11, 2, 12, 0, 0);

/** One timer of the fake clock. It has the methods `ref` and `unref` of a timer of Node, and they change nothing. */
interface FakeTimer {
  readonly delayMs: number;
  cancelled: boolean;
  ref(): FakeTimer;
  unref(): FakeTimer;
  hasRef(): boolean;
}

/** The fake clock of one case. */
export interface FakeClock {
  /** The delay in milliseconds of each timer that the client started, in order. */
  readonly delays: readonly number[];
  /** This function puts back the real timers and the real `Date.now`. */
  restore(): void;
}

/**
 * This function replaces `setTimeout`, `clearTimeout` and `Date.now` with a fake clock. `Date.now` gives `CLOCK_MS`.
 * Each timer records its delay. A timer of 0 ms starts at the next turn of the event loop. With `jump`, each other timer
 * also starts at the next turn, as if the clock jumps to its end. Without `jump`, such a timer does not start.
 */
export function fakeClock(jump: boolean): FakeClock {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now };
  const delays: number[] = [];
  const fakes = new WeakSet<object>();
  const fakeSetTimeout = (handler: (...args: unknown[]) => void, ms?: number, ...args: unknown[]): FakeTimer => {
    const timer: FakeTimer = {
      delayMs: typeof ms === "number" && ms > 0 ? ms : 0,
      cancelled: false,
      ref: () => timer,
      unref: () => timer,
      hasRef: () => false,
    };
    fakes.add(timer);
    delays.push(timer.delayMs);
    if (jump || timer.delayMs === 0) {
      setImmediate(() => {
        if (!timer.cancelled) handler(...args);
      });
    }
    return timer;
  };
  const fakeClearTimeout = (timer: unknown): void => {
    if (typeof timer === "object" && timer !== null && fakes.has(timer)) (timer as FakeTimer).cancelled = true;
    else real.clearTimeout(timer as Parameters<typeof clearTimeout>[0]);
  };
  Object.assign(globalThis, { setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
  Date.now = () => CLOCK_MS;
  return {
    delays,
    restore: () => {
      Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout });
      Date.now = real.now;
    },
  };
}

/**
 * This function replaces `Math.random` with the fixed draws `draws`, in order and then again from the start. It gives the
 * function that puts back the real `Math.random`.
 */
export function fixedDraws(draws: readonly number[]): () => void {
  const real = Math.random;
  let next = 0;
  Math.random = () => {
    const draw = draws[next % draws.length] ?? 0;
    next += 1;
    return draw;
  };
  return () => {
    Math.random = real;
  };
}

/** The number of clients of the spread cases. */
const SPREAD_CLIENTS = 100;

/**
 * The draws of the spread cases: the fractions of 1 to 100 times the golden ratio. All 100 draws are different, and
 * they spread over the range from 0 to 1, as random draws do.
 */
export const SPREAD_DRAWS: readonly number[] = Array.from({ length: SPREAD_CLIENTS }, (_, index) => ((index + 1) * 0.618_033_988_749_894_9) % 1);

/** This function gives the line of the spread cases: the number of different delays of the first retry. */
export function spreadLine(delays: readonly number[]): string {
  return `retry 1 of ${countOf(delays.length, "client")}: ${countOf(new Set(delays).size, "different delay")}`;
}

/** The URL of the spread cases. No socket connects to it, because each connection fails. */
const SPREAD_URL = "ws://peer.invalid/";

/** A WebSocket class of the spread cases. Its constructor throws, as a connection to a stopped server fails. */
class FailedSocket {
  constructor() {
    throw new Error("The server is down.");
  }
}

/** The way of the spread cases to give the first delay. `default`: no option. `README`: the random value of the README. */
export type FirstDelay = "default" | "README";

/** This function gives the `minReconnectionDelay` of the README of `partysocket`: 1000 ms plus a random 0 to 4000 ms. */
const readmeDelay = (): number => 1000 + Math.random() * 4000;

/**
 * This function starts 100 clients of `partysocket` on a fake clock, with the draws `SPREAD_DRAWS`. Each connection
 * fails, so each client schedules a retry. The clock does not move, so no retry starts. The option `debugLogger` gives
 * the delay of each retry. The function gives the line of the first retry.
 */
export async function spreadLines(first: FirstDelay): Promise<string[]> {
  const restoreRandom = fixedDraws(SPREAD_DRAWS);
  const clock = fakeClock(false);
  const sockets: ReconnectingWebSocket[] = [];
  const delays: number[][] = [];
  try {
    for (let client = 0; client < SPREAD_CLIENTS; client += 1) {
      const own: number[] = [];
      delays.push(own);
      const debugLogger = (...args: unknown[]): void => {
        if (args[1] === "next delay" && typeof args[2] === "number") own.push(args[2]);
      };
      const options = { WebSocket: FailedSocket, maxRetries: 1, debug: true, debugLogger };
      sockets.push(new ReconnectingWebSocket(SPREAD_URL, undefined, first === "README" ? { ...options, minReconnectionDelay: readmeDelay() } : options));
    }
    // The delay of the first connection is 0, and the delay of the first retry comes after the failure.
    if (!(await turns(() => delays.every((own) => own.length >= 2)))) throw new Error("A client did not schedule its first retry.");
    return [spreadLine(delays.map((own) => own[1] ?? 0))];
  } finally {
    for (const socket of sockets) socket.close();
    clock.restore();
    restoreRandom();
  }
}

/** The line of a correct client of the spread cases: each client has a different delay. */
const spreadOk: readonly string[] = [spreadLine(SPREAD_DRAWS)];

/**
 * The target `partysocket/reconnect-jitter`. The README tells a random default delay of 1000 to 5000 ms. The default of
 * `partysocket` 1.3.0 is 3000 ms for each client, and the package has no jitter option (F0047). Thus clients that lose
 * the same server try again at the same times.
 */
export const partysocketJitterTarget: ValueTarget = {
  id: "partysocket/reconnect-jitter",
  ...PARTYSOCKET,
  cases: [
    retryCase({
      clients: "100",
      input: "no jitter option",
      cell: "100 clients | no jitter option",
      what: "the random minReconnectionDelay of the README for each client",
      bad: false,
      expected: spreadOk,
      run: () => spreadLines("README"),
    }),
    retryCase({
      clients: "100",
      input: "no jitter option",
      cell: "100 clients | no jitter option",
      what: "the default options",
      bad: true,
      expected: spreadOk,
      run: () => spreadLines("default"),
    }),
  ],
};

/** The URL of the PostgREST cases. The peer is a `fetch` in the process, so no request leaves the process. */
const POSTGREST_URL = "http://peer.invalid";

/** The longest backoff of `@supabase/postgrest-js` in milliseconds. A correct client also keeps a Retry-After wait below it. */
export const LONGEST_BACKOFF_MS = 30_000;

/** The value of Retry-After in seconds of the cases with a normal wait and with an abort. */
const RETRY_SECONDS = "2";

/** The value of Retry-After as an HTTP-date: 5 seconds after the time of the fake clock. */
export const RETRY_DATE: string = new Date(CLOCK_MS + 5_000).toUTCString();

/** The value of Retry-After of the huge case: 1 day in seconds. */
const HUGE_SECONDS = "86400";

/** This function gives the line of one wait of the client after a Retry-After of `header`. */
export function waitLine(header: string, ms: number): string {
  return `Retry-After ${header}: a wait of ${String(ms)} ms`;
}

/** This function gives the line of one wait of the huge case. A wait up to `LONGEST_BACKOFF_MS` has the same line. */
export function boundedWaitLine(header: string, ms: number): string {
  return ms <= LONGEST_BACKOFF_MS ? `Retry-After ${header}: a wait of at most ${String(LONGEST_BACKOFF_MS)} ms` : waitLine(header, ms);
}

/** This function gives the reply of a busy peer: the status 503 with Retry-After `header`. */
const unavailable =
  (header: string) => (): Response =>
    new Response(JSON.stringify({ code: "PGRST002", message: "The schema cache is not ready." }), {
      status: 503,
      headers: { "content-type": "application/json", "retry-after": header },
    });

/** This function gives the reply of a ready peer: the status 200 with no rows. */
const rows = (): Response => new Response("[]", { status: 200, headers: { "content-type": "application/json" } });

/**
 * This function gives a PostgREST peer in the process, as a `fetch`. It gives the replies of `replies` in order, and
 * then the last reply again. A request with an aborted signal fails with the reason of the abort, as the real `fetch` does.
 */
export function peerFetch(replies: readonly (() => Response)[]): typeof fetch {
  let next = 0;
  return (_input, init) => {
    const signal = init?.signal;
    if (signal?.aborted === true) return Promise.reject(signal.reason as Error);
    const reply = replies[Math.min(next, replies.length - 1)];
    next += 1;
    return reply === undefined ? Promise.reject(new Error("The peer has no reply.")) : Promise.resolve(reply());
  };
}

/**
 * This function sends one select of `@supabase/postgrest-js` to the peer on a fake clock that jumps. The peer gives the
 * status 503 with Retry-After `header`, and then rows. The function gives the line of each wait and the status of the
 * result. With `bounded`, the line of a wait tells only if it is above the longest backoff.
 */
export async function retryAfterLines(header: string, bounded: boolean): Promise<string[]> {
  const clock = fakeClock(true);
  try {
    const client = new PostgrestClient(POSTGREST_URL, { fetch: peerFetch([unavailable(header), rows]) });
    const result = await client.from("orders").select("*");
    const line = bounded ? boundedWaitLine : waitLine;
    return [...clock.delays.map((ms) => line(header, ms)), `the retry gets status ${String(result.status)}`];
  } finally {
    clock.restore();
  }
}

/** This function gives the name of a thrown value, for example `AbortError`. */
const nameOf = (error: unknown): string => (typeof error === "object" && error !== null && "name" in error ? String(error.name) : typeof error);

/**
 * This function sends one select of `@supabase/postgrest-js` to the peer on a fake clock that does not move. The peer
 * gives the status 503 with Retry-After 2. During the wait, the caller aborts the select. The function gives the line
 * of the wait and the end of the select. A wait that ignores the abort does not end, because the clock does not move.
 */
export async function abortLines(): Promise<string[]> {
  const controller = new AbortController();
  const clock = fakeClock(false);
  let end: string | undefined;
  try {
    const client = new PostgrestClient(POSTGREST_URL, { fetch: peerFetch([unavailable(RETRY_SECONDS), rows]) });
    void client
      .from("orders")
      .select("*")
      .abortSignal(controller.signal)
      .throwOnError()
      .then(
        (result) => {
          end = `the abort ends the select with the status ${String(result.status)}`;
        },
        (error: unknown) => {
          end = `the abort ends the select at once with ${nameOf(error)}`;
        },
      );
    if (!(await turns(() => clock.delays.length > 0))) throw new Error("The client did not wait before its retry.");
    controller.abort();
    await turns(() => end !== undefined);
    return [...clock.delays.map((ms) => waitLine(RETRY_SECONDS, ms)), end ?? "the select still waits after the abort"];
  } finally {
    clock.restore();
  }
}

/** The line of the end of a select after a correct wait. */
const retryOk = "the retry gets status 200";

/**
 * The target `postgrest-js/retry-after`. RFC 9110 lets Retry-After be a count of seconds or an HTTP-date. For the
 * HTTP-date, `@supabase/postgrest-js` 2.119.2 reads `parseInt()` as 0 and retries at once. Its wait also has no upper
 * bound (F0170). The wait stops at an abort, and the number of seconds gives the right wait.
 */
export const postgrestRetryAfterTarget: ValueTarget = {
  id: "postgrest-js/retry-after",
  package: "@supabase/postgrest-js",
  version: "2.119.2",
  cases: [
    retryCase({
      clients: "1",
      input: "Retry-After seconds",
      cell: "1 client | Retry-After seconds",
      what: "a 503 with Retry-After 2, then rows",
      bad: false,
      expected: [waitLine(RETRY_SECONDS, 2_000), retryOk],
      run: () => retryAfterLines(RETRY_SECONDS, false),
    }),
    retryCase({
      clients: "1",
      input: "abort during the delay",
      cell: "1 client | abort during the delay",
      what: "a 503 with Retry-After 2, then an abort during the wait",
      bad: false,
      expected: [waitLine(RETRY_SECONDS, 2_000), "the abort ends the select at once with AbortError"],
      run: () => abortLines(),
    }),
    retryCase({
      clients: "1",
      input: "Retry-After HTTP-date",
      cell: "1 client | Retry-After HTTP-date",
      what: "a 503 with an HTTP-date 5 seconds after the clock, then rows",
      bad: true,
      expected: [waitLine(RETRY_DATE, 5_000), retryOk],
      run: () => retryAfterLines(RETRY_DATE, false),
    }),
    retryCase({
      clients: "1",
      input: "huge Retry-After",
      cell: "1 client | huge Retry-After",
      what: "a 503 with Retry-After 86400, then rows",
      bad: true,
      expected: [boundedWaitLine(HUGE_SECONDS, 0), retryOk],
      run: () => retryAfterLines(HUGE_SECONDS, true),
    }),
  ],
};

/** The longest delay of a manager of `socket.io-client` with the default options, in milliseconds. */
export const SOCKET_IO_MAX_MS = 5_000;

/** The draws of the backoff cases. The digit `Math.floor(draw * 10)` of each is different, so each branch of the jitter occurs. */
export const BRANCH_DRAWS: readonly number[] = [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95];

/** The backoff of a manager of `socket.io-client`. The manager keeps it in a private field. */
interface Backoff {
  duration(): number;
}

/** This function gives the line of one delay of the backoff cases. */
export function backoffLine(attempt: number, ms: number): string {
  return `attempt ${String(attempt)}: a delay of ${String(ms)} ms`;
}

/**
 * This function makes a manager of `socket.io-client` with the default options, and no connection. It asks its backoff
 * for the delays of the tries 1 to `first + count - 1`, with the draws `BRANCH_DRAWS`. The draws start again at the
 * try `first`. The function gives the line of each delay from the try `first`.
 */
export function backoffLines(first: number, count: number): string[] {
  const manager = new Manager("http://peer.invalid", { autoConnect: false });
  const { backoff } = manager as unknown as { readonly backoff: Backoff };
  const lines: string[] = [];
  let restoreRandom = fixedDraws(BRANCH_DRAWS);
  try {
    for (let attempt = 1; attempt < first; attempt += 1) backoff.duration();
    restoreRandom();
    restoreRandom = fixedDraws(BRANCH_DRAWS);
    for (let attempt = first; attempt < first + count; attempt += 1) lines.push(backoffLine(attempt, backoff.duration()));
    return lines;
  } finally {
    restoreRandom();
  }
}

/** This function gives the lines of a correct backoff from the try `first`: each delay is the longest delay. */
const backoffOk = (first: number, count: number): string[] =>
  Array.from({ length: count }, (_, index) => backoffLine(first + index, SOCKET_IO_MAX_MS));

/**
 * The target `socket.io-client/backoff-overflow`. From the try 5, each delay of the default backoff is the longest
 * delay of 5000 ms. At the try 1016, `1000 * 2 ** 1015` is `Infinity`. Then the jitter of `socket.io-client`
 * 4.8.4 gives 0 ms for each draw with an even digit (F0063).
 */
export const socketIoBackoffTarget: ValueTarget = {
  id: "socket.io-client/backoff-overflow",
  ...SOCKET_IO,
  cases: [
    retryCase({
      clients: "1",
      cell: "1 client | the default backoff",
      what: "the attempts 5 to 14",
      bad: false,
      expected: backoffOk(5, 10),
      run: () => Promise.resolve(backoffLines(5, 10)),
    }),
    retryCase({
      clients: "1",
      cell: "1 client | the default backoff",
      what: "the attempts 1016 to 1025",
      bad: true,
      expected: backoffOk(1016, 10),
      run: () => Promise.resolve(backoffLines(1016, 10)),
    }),
  ],
};

/** Each target of C045, in the order of the report. */
export const retryTimingTargets: readonly ValueTarget[] = [partysocketJitterTarget, postgrestRetryAfterTarget, socketIoBackoffTarget];
