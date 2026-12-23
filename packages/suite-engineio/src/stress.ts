/**
 * The faults and the load of the suites. A fault proxy puts the faults of a plan between a client and its server, and an
 * open-loop driver starts the operations of a schedule. The plans and the schedules are data of
 * `@mark1russell7/rigor-chaos`. A seed fixes each of them, so a run applies the same faults again.
 *
 * This module needs TCP, so it operates only in Node.js. The entry `./stress` gives it to the other suites.
 */
import { faultPlan, latencyQuantile, measureLoad, scheduleHeld, type Completion, type FaultPlan, type FaultSpec, type LoadMeasure, type Schedule } from "@mark1russell7/rigor-chaos";
import { startFaultProxy, type FaultProxy, type Protocol } from "@mark1russell7/rigor-proxy";
import type { Route } from "./harness.ts";

/** A route through a fault proxy. */
export interface FaultRoute extends Route {
  readonly proxy: FaultProxy;
}

/**
 * The faults that keep each byte and the order of the bytes: a split, a delay and a stall. Thus a client on this route
 * gives the same events as a client with no proxy. The points are in the first frames of each connection, because a
 * connection of HTTP long-polling can have only one exchange.
 */
export const wholeFaults: FaultSpec = {
  connections: 128,
  perConnection: 4,
  kinds: { split: 4, delay: 2, stall: 1 },
  within: { frame: 4 },
  ranges: { splitPieces: [2, 12], splitGapMs: [0, 4], delayMs: [1, 40], delayForMs: [20, 200], stallMs: [10, 80] },
};

/** The faults that end a connection: a cut (FIN) and a reset (RST). Each connection of the plan has one of them. */
export const lossFaults: FaultSpec = { connections: 128, perConnection: 1, kinds: { cut: 1, reset: 1 }, within: { frame: 4 } };

/** This function gives a plan that lets the first `connections` connections pass, and then has the faults of `plan`. */
export function after(connections: number, plan: FaultPlan): FaultPlan {
  return { ...plan, faults: plan.faults.map((fault) => ({ ...fault, connection: fault.connection + connections })) };
}

/**
 * This function gives a function that starts a fault proxy with a plan in front of a server. The faults of the plan
 * count from the first connection. The framers of `websocket`, the default, read the frames of HTTP too.
 */
export function through(plan: FaultPlan, protocol: Protocol = "websocket"): (server: { readonly host?: string; readonly port: number }) => Promise<FaultRoute> {
  return async (server) => {
    const proxy = await startFaultProxy({ target: { port: server.port, ...(server.host === undefined ? {} : { host: server.host }) }, plan, protocol });
    return { proxy, url: `http://127.0.0.1:${String(proxy.port)}`, close: () => proxy.close() };
  };
}

/** This function gives the plan of a spec and a seed, with its start as a function of the server. */
export function faulty(spec: FaultSpec, seed: string): (server: { readonly port: number }) => Promise<FaultRoute> {
  return through(faultPlan(spec, seed));
}

/** This function gives the number of faults of each kind that occurred, for the log of a check. */
export function faultCounts(proxy: FaultProxy): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const record of proxy.records) counts[record.kind] = (counts[record.kind] ?? 0) + 1;
  return counts;
}

/**
 * This function starts the operation `send` at each time of a schedule. It does not wait for an operation before the
 * next start, so a slow client does not slow its own load. After the last start, it waits at most `settleMs` for the
 * operations that are still open. An operation that rejects has no completion.
 */
export async function drive(plan: Schedule, send: (index: number) => Promise<unknown>, settleMs: number): Promise<LoadMeasure> {
  const start = performance.now();
  const now = (): number => performance.now() - start;
  const sent: number[] = [];
  const done: (number | null)[] = plan.times.map(() => null);
  const open: Promise<void>[] = [];
  for (const [index, time] of plan.times.entries()) {
    const wait = time - now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    sent.push(now());
    open.push(
      send(index).then(
        () => void (done[index] = now()),
        () => undefined,
      ),
    );
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all(open), new Promise((resolve) => (timer = setTimeout(resolve, settleMs)))]);
  clearTimeout(timer);
  const end = now();
  const completions = sent.map((at, index): Completion => ({ index, sent: at, done: done[index] ?? null }));
  return measureLoad(plan, completions, end);
}

/** The largest lag of a driver in ms. A larger lag tells that the computer did not start the load at its times. */
const lagLimitMs = 500;

/** This function gives one line on a load for the log of a check, with the lag of the driver. */
export function loadLine(measure: LoadMeasure): string {
  const held = scheduleHeld(measure, lagLimitMs);
  const at = (p: number): string => `p${String(p * 100)} ${latencyQuantile(measure, p).toFixed(1)} ms`;
  return `${String(measure.planned)} operations, ${String(measure.unfinished)} not complete, ${at(0.5)}, ${at(0.99)}, the driver ${held.held ? "held its schedule" : `was late: ${held.reason}`}`;
}
