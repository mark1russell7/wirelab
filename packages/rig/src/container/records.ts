/**
 * The records of the fault proxy of the rung `container`, as the test process reads them. The proxy writes one line of
 * JSON to `connections.jsonl` when a connection closes, and one line to `faults.jsonl` for each fault that it applies.
 * The files of the records hold the lines of each probe of a run, so a probe compares the counts before and after it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ContainerRoute } from "../peer-route.ts";

/** The counts of the records of the proxy at one time. */
export interface ProxyCounts {
  /** The count of the connections that the proxy closed. */
  readonly connections: number;
  /** The count of the faults that the proxy applied. */
  readonly faults: number;
}

/** The time in ms that `proxyCountsAfter` waits for the records of the last connections. */
const RECORD_WAIT_MS = 5_000;

/** This function gives the lines of the JSON lines file `name` of the records of the proxy on `route`. */
export function recordLines(route: ContainerRoute | undefined, name: string): unknown[] {
  if (route?.records === undefined) throw new Error("The route has no folder of records: set RIG_PROXY_RECORDS.");
  const file = join(route.records, name);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as unknown);
}

/** This function gives the counts of the records of the proxy on `route` at this time. */
export function proxyCounts(route: ContainerRoute | undefined): ProxyCounts {
  return { connections: recordLines(route, "connections.jsonl").length, faults: recordLines(route, "faults.jsonl").length };
}

/** This function waits until `test` is true or `limitMs` goes by. */
export async function waitFor(test: () => boolean, limitMs: number): Promise<void> {
  const end = Date.now() + limitMs;
  while (!test() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 100));
}

/**
 * This function gives the counts of the records that the proxy on `route` added after `before`. Each call of a probe
 * closes one connection at least, so the function waits until the proxy recorded `calls` new connections or until
 * `RECORD_WAIT_MS` goes by. The proxy writes a record only when a connection closes.
 */
export async function proxyCountsAfter(route: ContainerRoute | undefined, before: ProxyCounts, calls: number): Promise<ProxyCounts> {
  await waitFor(() => proxyCounts(route).connections - before.connections >= calls, RECORD_WAIT_MS);
  const now = proxyCounts(route);
  return { connections: now.connections - before.connections, faults: now.faults - before.faults };
}
