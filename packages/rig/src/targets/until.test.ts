import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { until, untilTurn, waitAtMost } from "./until.ts";

/** The folder `src` of the rig. */
const SRC = fileURLToPath(new URL("..", import.meta.url));

/** A line of a hand-made wait loop: a loop on a count of waited time, or on a clock. */
const WAIT_LOOP = /\bwaited\s*<|(?:Date|performance)\.now\(\)\s*<|while\s*\(.*\)\s*await\b/;

/** The files that keep a wait loop of their own, each with its reason. */
const KEPT: Readonly<Record<string, string>> = {
  "targets/until.ts": "The file holds the one wait of the rig.",
  "targets/deadline-race.ts": "The function stopUntil stops the event loop by design. The other two lines read if a deadline passed.",
  "probes/c013.ts": "The function settled waits for an agreement that holds for a time, not for one true read.",
};

/** This function gives the numbers of the lines of `lines` that look like a wait loop. */
export function waitLoopLines(lines: Iterable<string>): number[] {
  const hits: number[] = [];
  let at = 0;
  for (const line of lines) {
    at += 1;
    if (WAIT_LOOP.test(line)) hits.push(at);
  }
  return hits;
}

/** This function gives the paths of the TypeScript files under `dir`, relative to `SRC`, with forward slashes. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((one) => {
    const path = join(dir, one.name);
    if (one.isDirectory()) return sources(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [relative(SRC, path).split(sep).join("/")] : [];
  });
}

describe("until", () => {
  it("ends when the state comes", async () => {
    let ticks = 0;
    const third = (): boolean => {
      ticks += 1;
      return ticks >= 3;
    };
    await until("three ticks", third, 1_000, 1);
    expect(ticks).toBe(3);
  });

  it("throws with its subject at its limit", async () => {
    await expect(until("a state that never comes", () => false, 30)).rejects.toThrow("The wait for a state that never comes passed its limit of 30 ms.");
  });

  it("untilTurn sees a state that ends before the next timer", async () => {
    let turns = 0;
    const count = (): void => {
      turns += 1;
      if (turns < 10) setImmediate(count);
    };
    setImmediate(count);
    await untilTurn("the first turn", () => turns > 0);
    expect(turns).toBeLessThan(3);
  });

  it("untilTurn throws with its subject at its limit", async () => {
    await expect(untilTurn("a state that never comes", () => false, 30)).rejects.toThrow("The wait for a state that never comes passed its limit of 30 ms.");
  });

  it("waitAtMost gives false at its limit and true for the state", async () => {
    expect(await waitAtMost(() => false, 30)).toBe(false);
    expect(await waitAtMost(() => true, 30)).toBe(true);
  });
});

describe("the gate of the wait loops", () => {
  it("finds each line of a wait loop", () => {
    const lines = ["const end = Date.now() + 10;", "while (!done() && Date.now() < end) await tick();", "for (let waited = 0; waited < ms; waited += 10) await delay(10);", "await until(\"x\", done);"];
    expect(waitLoopLines(lines)).toEqual([2, 3]);
  });

  it("finds no wait loop of its own in the rig, except in the kept files", () => {
    const found = sources(SRC)
      .filter((path) => !(path in KEPT))
      .flatMap((path) => waitLoopLines(readFileSync(join(SRC, path), "utf8").split("\n")).map((line) => `${path}:${String(line)}`));
    // A wait loop of its own can end at its limit with no error, and then a case reads a wrong state. Use `until` or `waitAtMost`.
    expect(found).toEqual([]);
  });
});
