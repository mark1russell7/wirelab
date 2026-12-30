import { describe, expect, it } from "vitest";
import { untilArmServes } from "../kind/arm.test-kit.ts";
import { kindCuts, kindRouteOf, proxyPods } from "../kind/route.ts";
import { containerRouteOf } from "../peer-route.ts";
import { routedLifecycleTargets } from "../targets/lifecycle-targets.ts";
import { knownLifecycleFails, lifecycleFailLines, lifecycleLine, lifecycleRigProblems, runLifecycleProbe } from "./c013.ts";
import { writeReport } from "./report.ts";

/**
 * The arm of the probe of C013 at the rung `kind`. The workflow starts a kind cluster with `@mark1russell7/kind`. The
 * fault proxy of the rung `container` operates in a pod of a Deployment behind a Service of type NodePort. The peer of
 * each cell stays in the test process. The client connects to a node port of the worker.
 *
 * The backoff cell of `partysocket/ws` cuts its first connection with a deletion of the pod of the proxy
 * (`src/targets/partysocket.ts`). It waits until a new pod serves the route, and calls `reconnect()` in the backoff
 * wait. Thus the call comes in a real transition from an old pod to a new pod. The other cells have no loss of a
 * connection, so they have no cut.
 *
 * The targets are the targets of the rung `container`. The known fails come again with the observations of the rung
 * `container`, and each control passes.
 */
const route = containerRouteOf(process.env);
const kind = kindRouteOf(process.env);

/** The targets of C013 at this rung: each target of the rung `container`. */
const targets = routedLifecycleTargets;

/** The cells with a cut. Each other cell makes no cut. */
const CUT = ["partysocket/ws | reconnect() during a backoff wait of 10 s"];

describe("the cuts of C013 at the rung kind", () => {
  it("are in cells of the targets", () => {
    const lines = targets.flatMap((target) => target.cells.map((cell) => lifecycleLine({ target: target.id, detail: cell.detail })));
    expect(CUT.every((line) => lines.includes(line))).toBe(true);
  });
});

describe.runIf(route !== undefined && kind !== undefined)("C013 at the rung kind, on the lifecycle targets with a WebSocket or HTTP peer", () => {
  it("finds the known instances again across a deletion of the pod of the proxy, and each control passes", async () => {
    if (kind === undefined) throw new Error("The arm needs the kind route.");
    await untilArmServes("C013", kind);
    const results = await runLifecycleProbe(targets);
    writeReport(results, "c013-kind");
    expect(lifecycleRigProblems(results)).toEqual([]);
    expect(lifecycleFailLines(results)).toEqual(knownLifecycleFails(targets));
    // The backoff cell cuts one pod. The pod that serves at the end is not a pod that a cut deleted.
    const cuts = kindCuts();
    expect(cuts).toHaveLength(CUT.length);
    const serving = proxyPods(kind).filter((one) => one.ready && !one.deleting);
    expect(serving).toHaveLength(1);
    expect(cuts).not.toContain(serving[0]?.name);
  // The first green run (rig.yml run 47838887222) took 17 s. The limit is the limit of the arm of C011.
  }, 600_000);
});
