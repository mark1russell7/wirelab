import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { connectWebReplyTargets } from "../targets/connect-web.ts";
import { protobufTsGrpcWebReplyTargets } from "../targets/protobuf-ts-grpcweb.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c034.ts";
import { replyRigProblems } from "./reply-container.ts";
import { replyFailLines } from "./replies.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C034 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The scripted peer sends each error body and each stream with no end marker. The proxy splits and
 * delays each reply. Thus the client reads an error body or a stream that stops before its end marker in pieces, on a
 * real socket. The judges and the expectations are the judges and the expectations of the rung `process`.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/**
 * The targets of C034 with a scripted peer: the calls of `@connectrpc/connect-web` and `@protobuf-ts/grpcweb-transport`.
 * The other reply targets stay at the rung `process`.
 */
const targets = [...connectWebReplyTargets, ...protobufTsGrpcWebReplyTargets];

describe.runIf(route !== undefined && arm === undefined)(`C034 at the rung ${wireRungOf()}, on connect-web and protobuf-ts`, () => {
  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c034-${wireRungOf()}`);
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets.map((one) => one.id)));
    // The proxy closed a connection for each call at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C034 on an arm at the rung container",
  () => {
    it("finds the fault again on the base commit, and no fault on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const before = proxyCounts(route);
      const results = await runProbe(targets.filter((one) => arm.arm.targets.includes(one.id)));
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      expect(replyRigProblems(results)).toEqual([]);
      // The base commit gives the fails of the release. The fix of connect-web keeps the code of the HTTP status
      // for a body that is not JSON, and gives a protocol error for a stream with no end marker. The fix of protobuf-ts
      // gives the codes of the gRPC tables.
      expect(replyFailLines(results)).toEqual(arm.kind === "base" ? knownFailLines(arm.arm.targets) : []);
      const added = await proxyCountsAfter(route, before, results.length);
      expect(added.faults).toBeGreaterThan(0);
    }, 180_000);
  },
);
