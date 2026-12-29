import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { connectWebReplyTargets } from "../targets/connect-web.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c003.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C003 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. Each status message of a case has a bad escape. The scripted peer sends it in a trailer frame, in
 * the headers of a trailers-only response and in an HTTP error. The proxy splits and delays each reply. Thus the client
 * reads the trailer frame in pieces, on a real socket. The judges and the expectations of the rung `process` stay.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C003 with a scripted peer: the calls of `@connectrpc/connect-web`. The other reply targets stay at the rung `process`. */
const targets = connectWebReplyTargets;

describe.runIf(route !== undefined && arm === undefined)(`C003 at the rung ${wireRungOf()}, on @connectrpc/connect-web`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c003-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets.map((one) => one.id)));
    // The proxy closed a connection for each call at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C003 on an arm at the rung container",
  () => {
    it("finds the fault again on the base commit, and no fault on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const results = await runProbe(targets.filter((one) => arm.arm.targets.includes(one.id)));
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(replyRigProblems(results)).toEqual([]);
      // The base commit gives the fails of the release. The fix keeps the code of the wire for each bad escape.
      expect(replyFailLines(results)).toEqual(arm.kind === "base" ? knownFailLines(arm.arm.targets) : []);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 180_000);
  },
);
