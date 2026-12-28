import { describe, expect, it } from "vitest";
import { sweepTarget } from "../targets/sweep-cases.ts";
import type { ValueTarget } from "../targets/target.ts";
import { knownFailProblems, sweepKnownLines } from "./sweep-known.ts";
import { runSweep } from "./sweeps.ts";

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** This function gives one target of the package ws whose case gives `value` after `ms` milliseconds. */
const target = (topic: string, value: string, ms: number): ValueTarget =>
  sweepTarget("ws", topic, [
    {
      detail: "one case",
      expected: ["right"],
      call: async () => {
        await wait(ms);
        return [value];
      },
    },
  ]);

describe("the run of a sweep", () => {
  it("gives the results in the order of the targets, and a wrong value fails", async () => {
    const results = await runSweep("C048", [target("slow", "right", 60), target("wrong", "other", 1), target("quick", "right", 1)], 3);
    expect(results.map((one) => [one.target, one.verdict])).toEqual([
      ["ws/slow", "pass"],
      ["ws/wrong", "fail"],
      ["ws/quick", "pass"],
    ]);
  });

  it("runs at most as many targets at the same time as it has lanes", async () => {
    let [active, most] = [0, 0];
    const counted = Array.from({ length: 5 }, (_, index) =>
      sweepTarget("ws", `target-${String(index)}`, [
        {
          detail: "one case",
          expected: [],
          call: async () => {
            active += 1;
            most = Math.max(most, active);
            await wait(5);
            active -= 1;
            return [];
          },
        },
      ]),
    );
    await runSweep("C048", counted, 1);
    expect(most).toBe(1);
    await runSweep("C048", counted, 3);
    expect(most).toBe(3);
  });

  it("gives the known lines of its own targets only", () => {
    expect(sweepKnownLines("C048", [target("slow", "right", 1)])).toEqual([]);
  });
});

describe("the known fails of the sweeps", () => {
  it("give a problem for a finding of a different class, and for an instance whose class is proven", () => {
    const lines = { "a/x | one": "F0001", "a/x | two": "F0002", "a/x | three": "W26-R133" };
    expect(knownFailProblems(lines, new Set(["F0001"]), new Set())).toEqual(["a/x | two: F0002 is not a finding of the class."]);
    expect(knownFailProblems(lines, new Set(["F0001", "F0002"]), new Set(["C010"]))).toEqual(["a/x | three: the class C010 is proven, so the instance of W26-R133 needs its finding."]);
  });
});
