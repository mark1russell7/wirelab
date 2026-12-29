import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { connectWebReplyTargets } from "../targets/connect-web.ts";
import { CLASS_ID, connectWebKnownFailLines, runProbe } from "./c033.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C033 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The scripted peer sends the status 13 with the details of the code 0 in a trailer frame and in
 * trailers-only headers. It also sends error bodies that are not an object. The proxy splits and delays
 * each reply.
 * The judges and the expectations are the judges and the expectations of the rung `process`.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C033 with a scripted peer: the calls of `@connectrpc/connect-web`. The other reply targets stay at the rung `process`. */
const targets = connectWebReplyTargets;

describe.runIf(route !== undefined && arm === undefined)(`C033 at the rung ${wireRungOf()}, on @connectrpc/connect-web`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c033-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(connectWebKnownFailLines(targets.map((one) => one.id)));
    // The proxy closed a connection for each call at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C033 on an arm at the rung container",
  () => {
    it("finds the fault again on the base commit, and no fault on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const results = await runProbe(targets.filter((one) => arm.arm.targets.includes(one.id)));
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(replyRigProblems(results)).toEqual([]);
      // The base commit gives the fails of the release. The fix gives the status 13 when the details have the code 0.
      expect(replyFailLines(results)).toEqual(arm.kind === "base" ? connectWebKnownFailLines(arm.arm.targets) : []);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 180_000);
  },
);
