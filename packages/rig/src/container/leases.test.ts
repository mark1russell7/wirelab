import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { threadId } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { LEASES_FILE, leasePair, leasesBefore, processLives, type Lease } from "./leases.ts";

const folders: string[] = [];

/** This function gives a new folder of records. The test removes it at its end. */
function recordsFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "wirelab-leases-"));
  folders.push(folder);
  return folder;
}

/** This function gives the leases of the file of the folder `records`. */
function leasesOf(records: string): Lease[] {
  return readFileSync(join(records, LEASES_FILE), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Lease);
}

/** This function writes the leases of the processes `pids` to the folder `records`, one line for each process. */
function writeLeases(records: string, pids: readonly number[]): void {
  writeFileSync(join(records, LEASES_FILE), pids.map((pid, at) => `${JSON.stringify({ lease: `earlier-${String(at)}`, pid, thread: 0 })}\n`).join(""));
}

/** A process that is alive, and not this process: the parent of this process. */
const LIVE = process.ppid;
/** A process id that the test tells the function is not alive. */
const DEAD = 4_000_001;
/** This function tells that only `DEAD` is not alive. */
const lives = (pid: number): boolean => pid !== DEAD;

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("the leases of the pairs of the route", () => {
  it("gives each pair one time, in the order of the file, and writes one line for each lease", () => {
    const records = recordsFolder();
    expect([leasePair(records, 3), leasePair(records, 3), leasePair(records, 3)]).toEqual([0, 1, 2]);
    const leases = leasesOf(records);
    expect(leases.map((one) => [one.pid, one.thread])).toEqual([0, 1, 2].map(() => [process.pid, threadId]));
    expect(new Set(leases.map((one) => one.lease)).size).toBe(3);
  });

  it("makes the folder of the records when the folder is not there", () => {
    const records = join(recordsFolder(), "new", "folder");
    expect(leasePair(records, 2)).toBe(0);
    expect(leasesOf(records)).toHaveLength(1);
  });

  it("gives no pair two times to one process, and tells how to get more pairs", () => {
    const records = recordsFolder();
    expect([leasePair(records, 2), leasePair(records, 2)]).toEqual([0, 1]);
    expect(() => leasePair(records, 2)).toThrow(/2 pairs of ports.*one time only.*RIG_PROXY_PORTS and RIG_PEER_PORTS/);
    // Each place that the process examined stays in the file, so a later process counts on from it.
    expect(leasesOf(records)).toHaveLength(4);
  });

  it("goes on from the count of an earlier process, and does not start again at the first pair", () => {
    const records = recordsFolder();
    writeLeases(records, [DEAD, DEAD, DEAD]);
    expect([leasePair(records, 4, lives), leasePair(records, 4, lives)]).toEqual([3, 0]);
  });

  it("takes the pair of a process that is not alive, when the pairs turn", () => {
    const records = recordsFolder();
    writeLeases(records, [DEAD, DEAD]);
    expect([leasePair(records, 2, lives), leasePair(records, 2, lives)]).toEqual([0, 1]);
  });

  it("does not take the pair of a live process, and takes the next free pair", () => {
    const records = recordsFolder();
    writeLeases(records, [LIVE, DEAD, DEAD]);
    // The place 3 is the pair 0 of the live process, so the lease is the place 4: the pair 1.
    expect(leasePair(records, 3, lives)).toBe(1);
    expect(leasesOf(records).map((one) => one.pid)).toEqual([LIVE, DEAD, DEAD, process.pid, process.pid]);
    expect(leasePair(records, 3, lives)).toBe(2);
    // The process examined the pair 0 and took the pairs 1 and 2, so it has no free pair.
    expect(() => leasePair(records, 3, lives)).toThrow(/no pair is free/);
  });

  it("reads only the lines before its own line", () => {
    const text = '{"lease":"a","pid":1,"thread":0}\n{"lease":"b","pid":2,"thread":3}\n{"lease":"c","pid":3,"thr';
    expect(leasesBefore(text, "a")).toEqual([]);
    expect(leasesBefore(text, "b")).toEqual([{ lease: "a", pid: 1, thread: 0 }]);
    expect(() => leasesBefore(text, "d")).toThrow(/does not have the lease d/);
  });

  it("tells if a process is alive", () => {
    expect(processLives(process.pid)).toBe(true);
    expect(processLives(LIVE)).toBe(true);
    // A child that ended is not alive.
    const child = spawnSync(process.execPath, ["-e", ""]);
    expect(child.status).toBe(0);
    expect(processLives(child.pid)).toBe(false);
  });
});
