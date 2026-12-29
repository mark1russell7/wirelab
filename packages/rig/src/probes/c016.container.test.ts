import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { connectWebTargets } from "../targets/connect-web.ts";
import { CLASS_ID, CONNECT_WEB_KNOWN_FAILS, failLines, runProbe } from "./c016.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C016 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The scripted peer sends each stream with frames after its end marker. The proxy splits the body of
 * each reply into 2 to 6 writes, so the end marker and the frames after it can arrive in different reads of the
 * client. The oracle and the expectations are the oracle and the expectations of the rung `process`.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C016 with a scripted peer. The session targets and the decoders in the test process stay at the rung `process`. */
const targets = connectWebTargets;

describe.runIf(route !== undefined && arm === undefined)(`C016 at the rung ${wireRungOf()}, on @connectrpc/connect-web`, () => {
  it("finds the known instance again across the container network, and each control gives its values", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c016-${wireRungOf()}`);
    // The controls (after "none") are in the results too. A control with no value is a fail, so this line holds them.
    expect(failLines(results)).toEqual([...CONNECT_WEB_KNOWN_FAILS]);
    expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${one.target}: ${one.outcome}`)).toEqual([]);
    // The proxy closed a connection for each call at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C016 on an arm at the rung container",
  () => {
    it("finds the fault again on the base commit, and no fault on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const results = await runProbe(targets.filter((one) => arm.arm.targets.includes(one.id)));
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      // The base commit gives the fails of the release. The fix refuses each frame after the EndStreamResponse.
      expect(failLines(results)).toEqual(arm.kind === "base" ? [...CONNECT_WEB_KNOWN_FAILS] : []);
      expect(results.filter((one) => one.verdict === "inconclusive").map((one) => `${one.target}: ${one.outcome}`)).toEqual([]);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 180_000);
  },
);
