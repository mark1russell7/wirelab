import { catalog } from "@wirelab/catalog";
import { describe, expect, it } from "vitest";
import { kindCuts, kindRouteOf, proxyPods, untilOnePodServes } from "../kind/route.ts";
import { containerRouteOf } from "../peer-route.ts";
import { publicRunProblems } from "../security-gate.ts";
import { peerConnections } from "../targets/escape-peer.ts";
import { wireReconnectStateTargets } from "../targets/reconnect-state.ts";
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
 * The targets are the targets of the rung `container`. The `mqtt` cases cut their connection to a broker on a TCP peer.
 * The `rxjs`, `pusher-js` and `@microsoft/signalr` cases cut their connection to a WebSocket peer (W26-R118). A case
 * with no loss makes no cut: the switch of the `rxjs` streams, and each case of `rxjs/websocket-buffer`.
 */
const route = containerRouteOf(process.env);
const kind = kindRouteOf(process.env);

/** The targets of C012 at this rung: each wire target of the rung `container`. */
const targets = wireReconnectStateTargets();

/** The outcome of each known fail at this rung. A known fail with a different outcome fails the gate. */
const KIND_OUTCOMES: Readonly<Record<string, string>> = {
  "rxjs/websocket-multiplex | unsubscribe | two streams, a connection loss, then retry()": 'value ["sub a","unsub b","sub b"]',
  "rxjs/websocket-buffer | buffered send | the first attempt fails, then retry()": 'value ["none"]',
  "pusher-js/resubscribe | unsubscribe | unsubscribe() of a pending subscription": 'value ["subscribe rig"]',
  "mqtt/resend-flags | publish QoS 1/2 | QoS 1 with no PUBACK, Session Present 1": 'value ["publish t qos 1 dup 0"]',
  "mqtt/resend-flags | publish QoS 1/2 | QoS 2 with no PUBREC, Session Present 1": 'value ["publish t qos 2 dup 0"]',
  "mqtt/session-state | publish QoS 1/2 | QoS 1 with no PUBACK, Clean Start 1": 'value ["publish t qos 1 dup 0"]',
  "mqtt/session-state | publish QoS 1/2 | QoS 1 with no PUBACK, Session Present 0": 'value ["publish t qos 1 dup 0"]',
  "@microsoft/signalr/failed-resume | buffered send | the new connection has no stateful reconnect": 'value ["invocations to the server 0","invocations to the client 0"]',
};

/** The cases with no loss. They make no cut. Each other case makes one cut. */
const NO_CUT = [
  "rxjs/websocket-multiplex | unsubscribe | unsubscribe a, then subscribe b",
  "rxjs/websocket-buffer | buffered send | the first attempt opens",
  "rxjs/websocket-buffer | buffered send | the first attempt fails, then retry()",
];

describe("the known fails of C012 at the rung kind", () => {
  it("each have an outcome, and each outcome is a known fail", () => {
    expect(Object.keys(KIND_OUTCOMES)).toEqual(knownFailLines(targets));
  });

  it("are the known fails of the rung container on the same cases, with the same outcomes", () => {
    const containerLines = valueLines(wireReconnectStateTargets());
    expect(valueLines(targets).every((line) => containerLines.includes(line))).toBe(true);
    expect(NO_CUT.every((line) => containerLines.includes(line))).toBe(true);
    expect(Object.entries(KIND_OUTCOMES)).toEqual(Object.entries(CONTAINER_OUTCOMES).filter(([line]) => line in KIND_OUTCOMES));
  });
});

describe.runIf(route !== undefined && kind !== undefined)("C012 at the rung kind, on rxjs, pusher-js, mqtt and signalr", () => {
  it("runs only on packages with a public finding of the class", () => {
    expect(publicRunProblems(catalog, CLASS_ID, targets.map((one) => one.package))).toEqual([]);
  });

  it("finds the known instances again after a deletion of the pod of the proxy, with their outcomes, and each control passes", async () => {
    if (kind === undefined) throw new Error("The arm needs the kind route.");
    await untilOnePodServes(kind, 60_000);
    const peersBefore = peerConnections();
    const results = await runProbe(targets);
    writeReport(results, "c012-kind");
    expect(replyRigProblems(results)).toEqual([]);
    expect(replyFailLines(results)).toEqual(knownFailLines(targets));
    const fails = results.filter((one) => one.verdict === "fail").map((one) => `${replyLine(one)}: ${one.outcome}`);
    expect(fails).toEqual(Object.entries(KIND_OUTCOMES).map(([line, outcome]) => `${line}: ${outcome}`));
    // Each case with a loss cuts one pod, and each cut deletes a different pod.
    const cuts = kindCuts();
    expect(cuts).toHaveLength(results.length - NO_CUT.length);
    expect(new Set(cuts).size).toBe(cuts.length);
    // Each case connects one time or more, and each case with a cut connects again after it.
    expect(peerConnections() - peersBefore).toBeGreaterThanOrEqual(results.length + cuts.length);
    // The pod that serves at the end is not a pod that a cut deleted.
    const serving = proxyPods(kind).filter((one) => one.ready && !one.deleting);
    expect(serving).toHaveLength(1);
    expect(cuts).not.toContain(serving[0]?.name);
  // With each wire target, the first green run (rig.yml run 47837379994) took 288 s. The limit is more than 3 times that.
  }, 900_000);
});
