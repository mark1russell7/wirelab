import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { untilArmServes } from "../kind/arm.test-kit.ts";
import { kindCuts, kindRouteOf, proxyPods } from "../kind/route.ts";
import { containerRouteOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { wireLateEventTargets } from "../targets/late-events.ts";
import { CLASS_ID, CONTAINER_OUTCOMES, knownFailLines, runProbe } from "./c011.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";
import { valueLines } from "./values.ts";

/**
 * The arm of the probe of C011 at the rung `kind`. The workflow starts a kind cluster with `@mark1russell7/kind`. The
 * fault proxy of the rung `container` operates in a pod of a Deployment behind a Service of type NodePort. The client and
 * the WebSocket peer stay in the test process. The client connects to a node port of the worker.
 *
 * The `pusher-js` cases cut the first connection with a deletion of the pod of the proxy (`src/kind/route.ts`). The
 * client gets the code 1006, waits 1 s and tries again. The `rxjs` and `@microsoft/signalr` cases end their first
 * connection with a call of the app, so they have no cut.
 *
 * The targets are the targets of the rung `container`. The known fails of `rxjs` and `@microsoft/signalr` come again
 * with the outcomes of the rung `container`. The known fail of `pusher-js` does not come again at this rung (`KIND_PASSES`).
 */
const route = containerRouteOf(process.env);
const kind = kindRouteOf(process.env);

/** The targets of C011 at this rung: each wire target of the rung `container`. */
const targets = wireLateEventTargets();

/**
 * The known fails that pass at this rung, with their outcomes. F0079 needs a connection that opens during the retry
 * wait of 1 s. At this rung, the app calls `connect()` in the gap after a deletion of the pod, so no pod serves. The try
 * fails, and the retry timer stops it. Thus the timer has no new connection to close.
 */
const KIND_PASSES: Readonly<Record<string, string>> = {
  "pusher-js/retry-timer | retry timer | connect() during the retry wait": 'value ["sockets 2","socket 2 open"]',
};

/** The outcome of each known fail at this rung. A known fail with a different outcome fails the gate. */
const KIND_OUTCOMES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CONTAINER_OUTCOMES).filter(([line]) => KIND_PASSES[line] === undefined),
);

/** The cases with no cut: the cases that end their first connection with a call of the app. Each other case makes one cut. */
const NO_CUT = valueLines(targets).filter((line) => !line.startsWith("pusher-js/"));

describe("the known fails of C011 at the rung kind", () => {
  it("are the known fails of the rung container, with the same outcomes, except each pass of the rung", () => {
    expect(Object.keys(KIND_PASSES).every((line) => CONTAINER_OUTCOMES[line] !== undefined)).toBe(true);
    expect(Object.keys(KIND_OUTCOMES)).toEqual(knownFailLines(targets).filter((line) => KIND_PASSES[line] === undefined));
    expect(NO_CUT).toHaveLength(4);
  });
});

describe.runIf(route !== undefined && kind !== undefined)("C011 at the rung kind, on rxjs, pusher-js and signalr", () => {
  it("runs only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again after a deletion of the pod of the proxy, with their outcomes, and each control passes", async () => {
    if (kind === undefined) throw new Error("The arm needs the kind route.");
    await untilArmServes("C011", kind);
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, "c011-kind");
    expect(replyRigProblems(results)).toEqual([]);
    const fails = results.filter((one) => one.verdict === "fail");
    expect(replyFailLines(results)).toEqual(Object.keys(KIND_OUTCOMES));
    expect(fails.map((one) => `${replyLine(one)}: ${one.outcome}`)).toEqual(Object.entries(KIND_OUTCOMES).map(([line, outcome]) => `${line}: ${outcome}`));
    const passes = results.filter((one) => KIND_PASSES[replyLine(one)] !== undefined).map((one) => `${replyLine(one)}: ${one.verdict} ${one.outcome}`);
    expect(passes).toEqual(Object.entries(KIND_PASSES).map(([line, outcome]) => `${line}: pass ${outcome}`));
    // Each case of pusher-js cuts one pod, and each cut deletes a different pod.
    const cuts = kindCuts();
    expect(cuts).toHaveLength(results.length - NO_CUT.length);
    expect(new Set(cuts).size).toBe(cuts.length);
    expect(peerConnections() - peersBefore).toBeGreaterThanOrEqual(results.length + cuts.length);
    // The pod that serves at the end is not a pod that a cut deleted.
    const serving = proxyPods(kind).filter((one) => one.ready && !one.deleting);
    expect(serving).toHaveLength(1);
    expect(cuts).not.toContain(serving[0]?.name);
  // The first green run (rig.yml run 47838887222) took 36 s. A pusher-js case waits up to 45 s for a new pod.
  }, 600_000);
});
