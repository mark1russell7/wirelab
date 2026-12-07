import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { currentArm } from "../arms.ts";
import { proxyCounts, proxyCountsAfter } from "../container/records.ts";
import { containerRouteOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { closeArgTargets } from "../targets/close-args.ts";
import { CLASS_ID, knownFailLines, runProbe } from "./c015.ts";
import { replyFailLines } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C015 at the rung `container`. The workflow starts a fault proxy in a Docker container and
 * sets the route. The peer of `terminal-peer.ts` and the scripted SockJS server listen on the route. Thus each
 * connection of the client goes through the proxy, and the proxy splits and delays each reply. The close frame and the
 * next message of the client go to the peer with no fault, so the peer reads them as on a direct connection. The
 * oracle and the expectations are the oracle and the expectations of the rung `process`.
 *
 * Each case waits at most 4 s for each event (`WAIT_MS` of `close-args.ts`). The proxy adds approximately 50 ms of
 * delay and 15 ms of split gaps to a connection (`src/container/plan.ts`), so these waits stay sufficient. Each case
 * has a limit of 10 s. This file adds no other bound of time.
 */
const route = containerRouteOf(process.env);
const arm = currentArm(process.env);

/** The targets of C015: `rxjs`, `partysocket` and `sockjs-client`. Each peer listens on the route. */
const targets = closeArgTargets;

describe.runIf(route !== undefined && arm === undefined)("C015 at the rung container, on the close arguments of rxjs, partysocket and sockjs-client", () => {
  it("runs only on packages with a public finding of the class", () => {
    // C015 is a security class. The gate holds the container arm too.
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again across the container network, and each control passes", async () => {
    const before = proxyCounts(route);
    const results = await runProbe(targets);
    writeReport(results, "c015-container");
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    // The proxy closed a connection for each case at least, and it applied the faults of its plan.
    const added = await proxyCountsAfter(route, before, results.length);
    expect(added.connections).toBeGreaterThanOrEqual(results.length);
    expect(added.faults).toBeGreaterThan(0);
  }, 180_000);
});
