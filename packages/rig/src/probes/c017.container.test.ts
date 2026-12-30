import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { limitCell } from "../cell-limit.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { concatBytes } from "../cuts.ts";
import { outcomeText } from "../outcome.ts";
import { containerRouteOf, wireRungOf } from "../peer-route.ts";
import { connectWebTargets } from "../targets/connect-web.ts";
import { CLASS_ID, CONNECT_WEB_KNOWN_FAILS, failLines, runProbe } from "./c017.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C017 at the rung `container`. The workflow starts a fault proxy in a Docker container
 * (`src/container/start-proxy.ts`) and sets the route. The scripted peer is in a container of its own. Each reply goes
 * through the proxy in the container, which splits and delays it, and then to the client. The oracle and the
 * expectations are the oracle and the expectations of the rung `process`.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C017 with a scripted peer. The other targets decode bytes in the test process, with no socket. */
const targets = connectWebTargets;

describe.runIf(route !== undefined && arm === undefined)(`C017 at the rung ${wireRungOf()}, on @connectrpc/connect-web`, () => {
  it("gives the values of each valid stream through the proxy, so the route works", async () => {
    for (const target of targets) {
      const outcome = await limitCell({ class: CLASS_ID, line: `${target.id} | the valid stream` }, () => target.run(concatBytes(target.stream().frames.map((frame) => frame.bytes))));
      expect(outcome.kind, `${target.id}: ${outcomeText(outcome)}`).toBe("value");
    }
  }, 60_000);

  it("finds the known instance again across the container network", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, `c017-${wireRungOf()}`);
    expect(failLines(results)).toEqual(expect.arrayContaining([...CONNECT_WEB_KNOWN_FAILS]));
    // Each cut inside the stream gives an error, as at the rung process.
    expect(results.filter((one) => one.verdict === "fail" && one.frame !== "after the end marker")).toEqual([]);
    // The proxy closed a connection for each call at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});

describe.runIf(route !== undefined && arm?.arm.class === CLASS_ID && arm.arm.targets.every((id) => targets.some((one) => one.id === id)))(
  "C017 on an arm at the rung container",
  () => {
    it("finds the fault again on the base commit, and no fault on the commit of the fix", async () => {
      if (arm === undefined) throw new Error("This run has no arm.");
      const results = await runProbe(targets.filter((one) => arm.arm.targets.includes(one.id)));
      writeReport(results, `arm-${arm.arm.id}-${arm.kind}-container`);
      // The base commit has the fault of connect-es#1901, so it gives the known fails of the release.
      if (arm.kind === "base") expect(failLines(results)).toEqual(expect.arrayContaining([...CONNECT_WEB_KNOWN_FAILS]));
      expect(armRunProblems(arm.arm, arm.kind, failLines(results))).toEqual([]);
    }, 180_000);
  },
);
