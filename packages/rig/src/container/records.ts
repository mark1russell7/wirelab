/**
 * The records of the fault proxy of the rung `container`, as the test process reads them. The proxy writes one line of
 * JSON to `connections.jsonl` when a connection closes, and one line to `faults.jsonl` for each fault that it applies.
 * The files of the records hold the lines of each probe of a run, so a probe compares the counts before and after it.
 *
 * At the rung `container` the folder of the records is a folder of this computer. At the rung `kind` it is in the pod of
 * the proxy, so this module reads the files with kubectl. A cut deletes the pod with its records. Thus a probe that
 * compares two counts at that rung also finds a pod that did not serve for the whole probe.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { wireRungOf, type ContainerRoute } from "../peer-route.ts";
import { kindRouteOf, podRecordCounts, podRecordText } from "../kind/route.ts";
import { until } from "../targets/until.ts";

/** The counts of the records of the proxy at one time. */
export interface ProxyCounts {
  /** The count of the connections that the proxy closed. */
  readonly connections: number;
  /** The count of the faults that the proxy applied. */
  readonly faults: number;
}

/** The wait of `proxyCountsAfter` for the records of the last connections, and the time between two reads, in ms. */
const RECORD_WAIT = { container: { limitMs: 5_000, everyMs: 100 }, kind: { limitMs: 20_000, everyMs: 500 } } as const;

/** This function gives the lines of the JSON lines file `name` of the records of the proxy on `route`. */
export function recordLines(route: ContainerRoute | undefined, name: string): unknown[] {
  if (route === undefined) throw new Error("The route is the rung process, so no proxy has records: set RIG_PROXY_PORTS.");
  const kind = kindRouteOf(process.env);
  const file = join(route.records, name);
  const text = kind === undefined ? (existsSync(file) ? readFileSync(file, "utf8") : "") : podRecordText(kind, name);
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as unknown);
}

/** This function gives the counts of the records of the proxy on `route` at this time. */
export function proxyCounts(route: ContainerRoute | undefined): ProxyCounts {
  const kind = kindRouteOf(process.env);
  if (route !== undefined && kind !== undefined) {
    const [connections = 0, faults = 0] = podRecordCounts(kind, ["connections.jsonl", "faults.jsonl"]);
    return { connections, faults };
  }
  return { connections: recordLines(route, "connections.jsonl").length, faults: recordLines(route, "faults.jsonl").length };
}

/**
 * This function gives the counts of the records that the proxy on `route` added after `before`. Each call of a probe
 * closes one connection at least. The proxy writes a record only when a connection closes. Thus the function waits for
 * `calls` new connections. After the limit of `RECORD_WAIT` for the rung it throws.
 */
export async function proxyCountsAfter(route: ContainerRoute | undefined, before: ProxyCounts, calls: number): Promise<ProxyCounts> {
  const { limitMs, everyMs } = RECORD_WAIT[wireRungOf()];
  await until(`the records of ${String(calls)} connections`, () => proxyCounts(route).connections - before.connections >= calls, limitMs, everyMs);
  const now = proxyCounts(route);
  return { connections: now.connections - before.connections, faults: now.faults - before.faults };
}
