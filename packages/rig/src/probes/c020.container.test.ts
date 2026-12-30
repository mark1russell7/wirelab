import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { decodeFailLines, decodeRigProblems } from "../decode-probe.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { apacheArrowRegionTarget } from "../targets/apache-arrow-ipc.ts";
import { CLASS_ID, knownArrowProblems, runProbe } from "./c020.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C020 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. For each input, a scripted peer sends the Arrow IPC stream as the body of one HTTP response. The
 * decoder gives the promise of the response to `tableFromIPC`, so the async reader of `apache-arrow` reads the body in
 * the pieces of the socket. The proxy splits and delays each response.
 * The oracle and the expectations are the oracle and the expectations of the rung `process`.
 *
 * Each decode has a limit of 5 s. The proxy adds approximately 50 ms of delay and 15 ms of split gaps to a connection
 * (`src/container/plan.ts`), so the limit stays sufficient. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C020. Each one reads its input from a peer on the route. */
const targets = [apacheArrowRegionTarget];

describe.runIf(route !== undefined && arm === undefined)(`C020 at the rung ${wireRungOf()}, on apache-arrow`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const run = await runProbe(targets, "wire");
    writeReport([...run.results], `c020-${wireRungOf()}`);
    expect(decodeRigProblems(run)).toEqual([]);
    expect(knownArrowProblems(run)).toEqual([]);
    // Each result and each control is one response. The proxy closed a connection for each, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, run.results.length);
    expect(added.connections).toBeGreaterThanOrEqual(run.results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C020 on an arm at the rung container",
  () => {
    it("finds the fault again on the base commit, and no fault of the covered cells on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const run = await runProbe(
        targets.filter((one) => arm.arm.targets.includes(one.id)),
        "wire",
      );
      writeReport([...run.results], `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(decodeRigProblems(run)).toEqual([]);
      expect(armRunProblems(arm.arm, arm.kind, decodeFailLines(run))).toEqual([]);
      const added = await proxyCountsAfter(route, before, run.results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 180_000);
  },
);
