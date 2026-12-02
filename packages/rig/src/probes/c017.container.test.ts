import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { armRunProblems, currentArm } from "../arms.ts";
import { concatBytes } from "../cuts.ts";
import { outcomeText } from "../outcome.ts";
import { containerRouteOf } from "../peer-route.ts";
import { connectWebTargets } from "../targets/connect-web.ts";
import { CLASS_ID, CONNECT_WEB_KNOWN_FAILS, failLines, runProbe } from "./c017.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C017 at the rung `container`. The workflow starts a fault proxy in a Docker container
 * (`src/container/start-proxy.ts`) and sets the route. The scripted peer stays in the test process. Each reply goes
 * through the proxy in the container, which splits and delays it, and then to the client. The oracle and the
 * expectations are the oracle and the expectations of the rung `process`.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C017 with a scripted peer. The other targets decode bytes in the test process, with no socket. */
const targets = connectWebTargets;

/** This function gives the lines of the JSON lines file `name` of the records of the proxy. */
function recordLines(name: string): unknown[] {
  if (route?.records === undefined) throw new Error("The route has no folder of records: set RIG_PROXY_RECORDS.");
  const file = join(route.records, name);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as unknown);
}

/** This function waits until `test` is true or `limitMs` goes by. The proxy writes a record when a connection closes. */
async function waitFor(test: () => boolean, limitMs: number): Promise<void> {
  const end = Date.now() + limitMs;
  while (!test() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 100));
}

describe.runIf(route !== undefined && arm === undefined)("C017 at the rung container, on @connectrpc/connect-web", () => {
  it("gives the values of each valid stream through the proxy, so the route works", async () => {
    for (const target of targets) {
      const outcome = await target.run(concatBytes(target.stream().frames.map((frame) => frame.bytes)));
      expect(outcome.kind, `${target.id}: ${outcomeText(outcome)}`).toBe("value");
    }
  }, 60_000);

  it("finds the known instance again across the container network", async () => {
    const results = await runProbe(targets);
    writeReport(results, "container");
    expect(failLines(results)).toEqual(expect.arrayContaining([...CONNECT_WEB_KNOWN_FAILS]));
    // Each cut inside the stream gives an error, as at the rung process.
    expect(results.filter((one) => one.verdict === "fail" && one.frame !== "after the end marker")).toEqual([]);
    // The proxy closed a connection for each call at least, and it applied the faults of its plan.
    await waitFor(() => recordLines("connections.jsonl").length >= results.length, 5_000);
    expect(recordLines("connections.jsonl").length).toBeGreaterThanOrEqual(results.length);
    expect(recordLines("faults.jsonl").length).toBeGreaterThan(0);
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
