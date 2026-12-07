import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { kindCuts, kindRouteOf, proxyPods } from "../kind/route.ts";
import { containerRouteOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { mqttResendFlagsTargetOf, mqttSessionStateTargetOf, wireReconnectStateTargets } from "../targets/reconnect-state.ts";
import { CLASS_ID, CONTAINER_OUTCOMES, knownFailLines, runProbe } from "./c012.ts";
import { replyFailLines, replyLine } from "./replies.ts";
import { replyRigProblems } from "./reply-container.ts";
import { writeReport } from "./report.ts";
import { valueLines } from "./values.ts";

/**
 * The arm of the probe of C012 at the rung `kind`. The workflow starts a kind cluster with `@mark1russell7/kind`. The
 * fault proxy of the rung `container` operates in a pod of a Deployment behind a Service of type NodePort. The client and
 * the scripted broker stay in the test process. The client connects to a node port of the worker. The pod connects to
 * the broker through the gateway of the Docker network of the cluster.
 *
 * The cut of each case is a deletion of the pod of the proxy (`src/kind/route.ts`). Kubernetes stops the process of the
 * pod, so the first connection closes. The ReplicaSet starts a new pod. Until the new pod is ready, the Service has no
 * endpoint, and kube-proxy refuses each try of the client. The client then connects again through a new pod.
 *
 * The targets are the `mqtt` targets of the rung `container`. The WebSocket targets of `rxjs`, `pusher-js` and
 * `@microsoft/signalr` stay at the rung `container`. Their peers end the first connection with the ledger. The cut of
 * this rung does not end it (W26-R118).
 */
const route = containerRouteOf(process.env);
const kind = kindRouteOf(process.env);

/** The targets of C012 at this rung. Each one connects to a broker on the route. */
const targets = [mqttResendFlagsTargetOf("wire"), mqttSessionStateTargetOf("wire")];

/** The outcome of each known fail at this rung. A known fail with a different outcome fails the gate. */
const KIND_OUTCOMES: Readonly<Record<string, string>> = {
  "mqtt/resend-flags | publish QoS 1/2 | QoS 1 with no PUBACK, Session Present 1": 'value ["publish t qos 1 dup 0"]',
  "mqtt/resend-flags | publish QoS 1/2 | QoS 2 with no PUBREC, Session Present 1": 'value ["publish t qos 2 dup 0"]',
  "mqtt/session-state | publish QoS 1/2 | QoS 1 with no PUBACK, Clean Start 1": 'value ["publish t qos 1 dup 0"]',
  "mqtt/session-state | publish QoS 1/2 | QoS 1 with no PUBACK, Session Present 0": 'value ["publish t qos 1 dup 0"]',
};

describe("the known fails of C012 at the rung kind", () => {
  it("each have an outcome, and each outcome is a known fail", () => {
    expect(Object.keys(KIND_OUTCOMES)).toEqual(knownFailLines(targets));
  });

  it("are the known fails of the rung container on the same cases, with the same outcomes", () => {
    const containerLines = valueLines(wireReconnectStateTargets());
    expect(valueLines(targets).every((line) => containerLines.includes(line))).toBe(true);
    expect(Object.entries(KIND_OUTCOMES)).toEqual(Object.entries(CONTAINER_OUTCOMES).filter(([line]) => line in KIND_OUTCOMES));
  });
});

describe.runIf(route !== undefined && kind !== undefined)("C012 at the rung kind, on mqtt", () => {
  it("runs only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again after a deletion of the pod of the proxy, with their outcomes, and each control passes", async () => {
    if (kind === undefined) throw new Error("The arm needs the kind route.");
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, "c012-kind");
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    const fails = results.filter((one) => one.verdict === "fail").map((one) => `${replyLine(one)}: ${one.outcome}`);
    expect(fails).toEqual(Object.entries(KIND_OUTCOMES).map(([line, outcome]) => `${line}: ${outcome}`));
    // Each case cuts one pod, and each cut deletes a different pod.
    const cuts = kindCuts();
    expect(cuts).toHaveLength(results.length);
    expect(new Set(cuts).size).toBe(cuts.length);
    // Each case connects two times or more: before and after its cut.
    expect(peerConnections() - peersBefore).toBeGreaterThanOrEqual(2 * results.length);
    // The pod that serves at the end is not a pod that a cut deleted.
    const serving = proxyPods(kind).filter((one) => one.ready && !one.deleting);
    expect(serving).toHaveLength(1);
    expect(cuts).not.toContain(serving[0]?.name);
  // The first green run (rig.yml run 47819641203) took 213 s. The limit is more than 3 times that, for a slow runner.
  }, 900_000);
});
