/**
 * The leases of the pairs of the route of the rung `container`. Each peer of a run takes one pair of ports. The pair
 * is a port of the proxy and the one port of a peer. The proxy on the first port connects only to the second port. Thus
 * the traffic of the client of one peer has no way to a different peer.
 *
 * One file holds the leases of a run, one line of JSON for each lease. The place of a line in the file gives its pair.
 * Each test process and each worker of a scenario adds its lines to the same file, so the count is the count of the run.
 * A new test file does not start again at the first pair.
 *
 * The pairs turn, so a pair can come again. Two rules keep the traffic of an earlier peer away from a later peer then:
 *
 * - A process takes a pair one time only. A client can stay alive after its cell, until its process ends.
 * - A process does not take a pair that a live process took. The clients of a process end with the process.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { threadId } from "node:worker_threads";

/** The name of the file of the leases in the folder of the records of the proxy. */
export const LEASES_FILE = "leases.jsonl";

/** One lease: one line of the file of the leases. */
export interface Lease {
  /** The id of the lease. It finds the line of a lease in the file again. */
  readonly lease: string;
  /** The process that took the lease. */
  readonly pid: number;
  /** The thread that took the lease: 0 for the main thread, and the id of a worker of a scenario. */
  readonly thread: number;
}

/** This function tells if the process `pid` is alive on this computer. */
export function processLives(pid: number): boolean {
  try {
    // The signal 0 sends nothing. The call only examines the process.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // The process is alive, and this process has no permission to send it a signal.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * This function gives the leases that come before the lease `lease` in the text `text` of the file of the leases. A
 * line after the lease can be in work in a different process, so the function reads no line after it.
 */
export function leasesBefore(text: string, lease: string): Lease[] {
  const at = text.indexOf(`{"lease":"${lease}"`);
  if (at < 0) throw new Error(`The file of the leases does not have the lease ${lease}.`);
  return text
    .slice(0, at)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Lease);
}

/**
 * This function takes the next free pair of a route with `count` pairs, and gives its place in the list of the pairs.
 * It adds one line to the file of the leases in the folder `records`. The place of the line, modulo `count`, is the
 * pair. The addition of a line is one write at the end of the file, so two processes get two different places.
 *
 * A pair is not free when this process took it before, or when a live process took it. Then the function takes the
 * next place. It throws after `count` places with no free pair. Then the run needs more pairs, or fewer peers in one
 * process.
 */
export function leasePair(records: string, count: number, lives: (pid: number) => boolean = processLives): number {
  mkdirSync(records, { recursive: true });
  const file = join(records, LEASES_FILE);
  for (let attempt = 0; attempt < count; attempt += 1) {
    const lease = randomUUID();
    const line: Lease = { lease, pid: process.pid, thread: threadId };
    appendFileSync(file, `${JSON.stringify(line)}\n`);
    const earlier = leasesBefore(readFileSync(file, "utf8"), lease);
    const pair = earlier.length % count;
    const holders = earlier.filter((_, place) => place % count === pair);
    if (holders.every((one) => one.pid !== process.pid && !lives(one.pid))) return pair;
  }
  throw new Error(
    `The route has ${String(count)} pairs of ports, and no pair is free for the process ${String(process.pid)}. ` +
      "A process takes a pair one time only, and it does not take a pair of a live process. " +
      "Give more ports to RIG_PROXY_PORTS and RIG_PEER_PORTS, or start fewer peers in one test file.",
  );
}
