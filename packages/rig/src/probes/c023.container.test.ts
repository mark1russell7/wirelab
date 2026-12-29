import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { stateTarget } from "../targets/state-apache-arrow.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c023.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C023 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. For each case, a scripted peer sends the Arrow IPC stream or file as the body of one HTTP response.
 * The reader gives the promise of the response to `tableFromIPC`, so the async reader of `apache-arrow` reads the body
 * in the pieces of the socket. The proxy splits and delays each response.
 * The oracle and the expectations are the oracle and the expectations of the rung `process`.
 *
 * Each case has a limit of 5 s. The proxy applies 2 faults to the first 2 reads from the peer on each connection
 * (`src/container/plan.ts`). A delay sends each read of a window of at most 50 ms at most 10 ms later. A split sends a
 * read in at most 6 writes, with at most 3 ms between two writes. Thus the limit stays sufficient. This file adds no
 * other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C023. Each one reads its input from a peer on the route. */
const targets = [stateTarget("wire")];

describe.runIf(route !== undefined && arm === undefined)(`C023 at the rung ${wireRungOf()}, on apache-arrow`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c023-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // Each case is one response. The proxy closed a connection for each, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C023 on an arm at the rung container",
  () => {
    it("finds the fault again on the base commit, and the fix closes only its cells, with no new fail", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const armTargets = targets.filter((one) => arm.arm.targets.includes(one.id));
      const results = await runProbe(armTargets);
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(replyRigProblems(results)).toEqual([]);
      // The base build gives the fails of the release. The fix closes the cells that it covers, and no new fail occurs.
      const covered = (line: string): boolean => (arm.arm.covers ?? [line]).some((cell) => line === cell || line.startsWith(`${cell} | `));
      if (arm.kind === "base") expect(replyFailLines(results)).toEqual(knownFailLines(armTargets));
      if (arm.kind === "fixed") expect(replyFailLines(results)).toEqual(knownFailLines(armTargets).filter((line) => !covered(line)));
      expect(armRunProblems(arm.arm, arm.kind, replyFailLines(results))).toEqual([]);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 180_000);
  },
);
