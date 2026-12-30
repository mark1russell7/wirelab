import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CellLimitError, limitCell } from "../cell-limit.ts";
import { captureChecks } from "../check-capture.ts";
import { untilFleetServes } from "../fleet/start.ts";
import { readRunReports } from "../probes/run-reports.ts";
import { CLUSTER_RECORDS_FORMAT, clusterRecordsPath, newEventsOnly, recordFailure, type ClusterRecords } from "./cluster-record.ts";
import { clusterStateOf, notServing, podLine, type ClusterState } from "./cluster-state.ts";
import { kindRouteOf } from "./route.ts";

/**
 * The state of the server group when its start failed in run 52648080109 of `rig.yml`. The file has the facts of the text output
 * of `kubectl describe pods` and `kubectl get events` of that run, in the form of `kubectl get --output json`.
 */
const LATE_POD = fileURLToPath(new URL("./fixtures/fleet-late-pod.json", import.meta.url));
const latePod = clusterStateOf(readFileSync(LATE_POD, "utf8"));

/**
 * An answer of `kubectl get pods,endpointslices,events --output json` from run 52676124761 of `rig.yml`. The cluster
 * deleted the server group at that time. The file has no annotation, no volume and no environment value, and few of the events.
 */
const recorded = clusterStateOf(readFileSync(new URL("./fixtures/cluster-answer.json", import.meta.url), "utf8"));

/** The time when the wait for the server group of that run ended. */
const AT = "2026-12-30T00:50:27Z";

/** This function gives a pod and an EndpointSlice of the proxy as an answer of kubectl. */
const proxyAnswer = (pods: readonly { readonly name: string; readonly address: string; readonly ready?: boolean; readonly deleting?: boolean }[], addresses: readonly string[]): ClusterState =>
  clusterStateOf(
    JSON.stringify({
      items: [
        ...pods.map((one) => ({
          kind: "Pod",
          metadata: { name: one.name, labels: { app: "rig-proxy" }, ...(one.deleting === true ? { deletionTimestamp: AT } : {}) },
          status: { phase: "Running", podIP: one.address, conditions: [{ type: "Ready", status: one.ready === false ? "False" : "True" }] },
        })),
        { kind: "EndpointSlice", metadata: { labels: { "kubernetes.io/service-name": "rig-proxy" } }, endpoints: [{ addresses, conditions: { ready: true } }] },
      ],
    }),
  );

describe("the state of the cluster from an answer of kubectl", () => {
  it("tells which pod of the server group did not start, and what it waited for", () => {
    expect(latePod.pods.map((one) => [one.name.slice(-5), one.app, one.ready, one.address, one.node])).toEqual([
      ["496vj", "rig-fleet", true, "10.244.1.23", "wirelab-rig-worker"],
      ["5cq82", "rig-fleet", true, "10.244.1.22", "wirelab-rig-worker"],
      ["slcqf", "rig-fleet", false, undefined, "wirelab-rig-worker"],
    ]);
    const late = latePod.pods[2];
    if (late === undefined) throw new Error("The answer has three pods.");
    expect(late.containers).toEqual([{ name: "server", image: "wirelab-rig-proxy:8dd700983313", ready: false, restarts: 0, state: "waiting", reason: "ContainerCreating" }]);
    expect(late.missing[0]).toEqual({ type: "PodReadyToStartContainers", since: "2026-12-30T00:50:02Z" });
    expect(podLine(late, AT)).toBe(
      "rig-fleet-6d7d974fd7-slcqf: not ready, phase Pending, no address, on its node for 25 s, server is waiting (ContainerCreating), not true: PodReadyToStartContainers Ready ContainersReady",
    );
  });

  it("gives the addresses of each Service, and the events with their times", () => {
    expect(latePod.services.map((one) => [one.service, one.addresses.map((address) => `${address.address} ${String(address.ready)} ${address.pod?.slice(-5) ?? ""}`)])).toEqual([
      ["rig-fleet-sticky", ["10.244.1.23 true 496vj", "10.244.1.22 true 5cq82"]],
      ["rig-fleet-spread", ["10.244.1.23 true 496vj", "10.244.1.22 true 5cq82"]],
    ]);
    // An event of the scheduler has only the field eventTime.
    expect(latePod.events.at(-1)).toMatchObject({ reason: "Scheduled", object: "Pod/rig-fleet-6d7d974fd7-slcqf", first: "2026-12-30T00:50:02.000000Z", last: "2026-12-30T00:50:02.000000Z", count: 1 });
  });

  it("tells for each image if the node had it, and the time of a pull", () => {
    expect(latePod.images.map((one) => [one.pod.slice(-5), one.source, one.pullMs])).toEqual([
      ["496vj", "on the node", undefined],
      ["5cq82", "on the node", undefined],
    ]);
    const pull = (reason: string, message: string): unknown => ({ kind: "Event", metadata: { uid: message }, involvedObject: { kind: "Pod", name: "p" }, reason, message, lastTimestamp: AT });
    const { images } = clusterStateOf(
      JSON.stringify({
        items: [
          pull("Pulling", 'Pulling image "a:1"'),
          pull("Pulled", 'Successfully pulled image "a:1" in 1.5s (2.1s including waiting). Image size: 120 bytes.'),
          pull("Pulled", 'Successfully pulled image "b:1" in 350ms (350ms including waiting). Image size: 120 bytes.'),
          pull("Pulled", 'Successfully pulled image "c:1" in 1m2.5s (1m3s including waiting). Image size: 120 bytes.'),
          pull("Failed", 'Failed to pull image "d:1": not found'),
        ],
      }),
    );
    expect(images.map((one) => [one.image, one.source, one.pullMs])).toEqual([
      ["a:1", "pulled", 1_500],
      ["b:1", "pulled", 350],
      ["c:1", "pulled", 62_500],
      ["d:1", "pull failed", undefined],
    ]);
  });

  it("reads a recorded answer: the pods that end, the pods that serve, the addresses and the events", () => {
    expect(recorded.pods.map((one) => [one.app, one.phase, one.ready, one.deleting, one.containers.map((container) => container.state)])).toEqual([
      ...Array.from({ length: 3 }, () => ["rig-fleet", "Succeeded", false, true, ["terminated"]]),
      ["rig-peer", "Running", true, false, ["running"]],
      ["rig-proxy", "Running", true, false, ["running"]],
    ]);
    expect(recorded.pods[0]?.missing[0]).toEqual({ type: "PodReadyToStartContainers", since: "2026-12-30T04:14:17Z", reason: "PodSandboxNotReady", message: "pod sandbox is not ready" });
    expect(recorded.services.map((one) => [one.service, one.addresses.length])).toEqual([["kubernetes", 1], ["rig-peer-control", 1], ["rig-peer", 1], ["rig-proxy", 1]]);
    expect(new Set(recorded.events.map((one) => one.reason))).toEqual(new Set(["Scheduled", "Pulled", "Created", "Started", "Unhealthy", "Killing"]));
    expect(recorded.images.map((one) => one.source)).toEqual(["on the node", "on the node"]);
    expect(recorded.events.every((one) => Number.isFinite(Date.parse(one.last ?? "")))).toBe(true);
    expect(notServing(recorded, "rig-proxy", AT)).toBeUndefined();
    expect(notServing(recorded, "rig-fleet", AT)).toMatch(/^0 pods of rig-fleet serve\. rig-fleet-66c69bf4cf-8s5fn: Kubernetes deletes it, phase Succeeded/);
  });

  it("refuses an answer that is not a list", () => {
    expect(() => clusterStateOf('{"kind":"Status"}')).toThrow("The answer of kubectl is not a list of objects.");
  });
});

describe("a route that serves", () => {
  const old = { name: "old", address: "10.244.1.19" };
  const young = { name: "new", address: "10.244.1.20" };

  it("has one ready pod, and the address of that pod only", () => {
    expect(notServing(proxyAnswer([young], [young.address]), "rig-proxy", AT)).toBeUndefined();
    // The pod of a cut is in the list until its end.
    expect(notServing(proxyAnswer([{ ...old, deleting: true }, young], [young.address]), "rig-proxy", AT)).toBeUndefined();
  });

  it.each([
    ["the pod of the cut only", proxyAnswer([{ ...old, deleting: true }], [old.address]), /^0 pods of rig-proxy serve\. old: Kubernetes deletes it/],
    ["a new pod that is not ready", proxyAnswer([{ ...old, deleting: true }, { ...young, ready: false }], []), /^0 pods of rig-proxy serve\. .*; new: not ready/],
    ["no address for the new pod", proxyAnswer([young], []), /^The Service rig-proxy has the ready addresses ""\. new: ready/],
    ["the address of the old pod", proxyAnswer([young], [old.address]), /^The Service rig-proxy has the ready addresses "10\.244\.1\.19"/],
    ["no pod", proxyAnswer([], []), /^0 pods of rig-proxy serve\. It has no pod\.$/],
  ])("does not have %s", (_name, state, why) => {
    expect(notServing(state, "rig-proxy", AT)).toMatch(why);
  });
});

describe.skipIf(process.platform === "win32")("the records of the cluster", () => {
  let folder: string;
  let env: Record<string, string>;

  /** This function writes the program `name` in the folder of the test. */
  const program = (name: string, text: string): string => {
    const path = join(folder, name);
    writeFileSync(path, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
    return path;
  };
  /** This function reads the one file of records in the folder of the test. */
  const written = (): ClusterRecords => {
    const [name, ...rest] = readdirSync(folder).filter((one) => one.endsWith("-kind.json"));
    if (name === undefined || rest.length > 0) throw new Error("The folder needs one file of records.");
    return JSON.parse(readFileSync(join(folder, name), "utf8")) as ClusterRecords;
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "rig-cluster-"));
    env = {
      RIG_RUNG: "kind",
      RIG_REPORT: join(folder, "rig.json"),
      RIG_PROXY_PORTS: "9200-9200",
      RIG_PEER_PORTS: "9600-9600",
      RIG_PROXY_RECORDS: folder,
      RIG_KIND_KUBECONFIG: join(folder, "kubeconfig"),
      RIG_KIND_KUBECTL: program("kubectl", `case "$3" in\nget) cat '${LATE_POD}' ;;\n*) echo 'error: timed out waiting for the condition' >&2; exit 1 ;;\nesac`),
    };
    program("docker", `echo "$2 $3 $4 $5"; echo 'kubelet: the journal of the node'`);
    vi.stubEnv("PATH", `${folder}:${process.env["PATH"] ?? ""}`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  it("have one record for each cell, with its result, and the journal of the node after a failure", async () => {
    expect(await limitCell({ class: "C013", line: "a | the first" }, () => Promise.resolve(1), undefined, env)).toBe(1);
    await expect(limitCell({ class: "C013", line: "a | the second" }, () => Promise.reject(new Error("the fault")), undefined, env)).rejects.toThrow("the fault");
    await expect(limitCell({ class: "C013", line: "a | the third" }, () => new Promise(() => undefined), 20, env)).rejects.toThrow(CellLimitError);
    const { format, arm, records } = written();
    expect([format, arm]).toEqual([CLUSTER_RECORDS_FORMAT, "C013"]);
    expect(records.map((one) => [one.cell, one.failure?.slice(0, 25), one.state?.pods.length, one.journals?.map((journal) => journal.node)])).toEqual([
      ["a | the first", undefined, 3, undefined],
      ["a | the second", "the fault", 3, ["wirelab-rig-worker"]],
      ["a | the third", "C013, a | the third: the ", 3, ["wirelab-rig-worker"]],
    ]);
    expect(records[1]?.journals?.[0]?.lines).toEqual(["wirelab-rig-worker journalctl --unit=kubelet --unit=containerd", "kubelet: the journal of the node"]);
  });

  it("do not change the result of a cell when the cluster gives no answer, and give an error record", async () => {
    program("kubectl", "echo 'the server is not there' >&2; exit 1");
    const capture = captureChecks();
    try {
      expect(await limitCell({ class: "C012", line: "a | b" }, () => Promise.resolve("the result"), undefined, env)).toBe("the result");
      expect(written().records.map((one) => [one.state, one.stateError?.includes("the server is not there")])).toEqual([[undefined, true]]);
      const spans = await capture.telemetry.spans();
      expect(spans.map((one) => [one.name, one.attributes["rig.check.outcome"]])).toEqual([
        ["rig.check cell", "ok"],
        ["rig.check cluster-record", "error"],
      ]);
      expect(await capture.telemetry.logRecords()).toHaveLength(1);
      // After a failed read, the next read has a short limit. A good read then gives the state again.
      program("kubectl", "exec sleep 20");
      await limitCell({ class: "C012", line: "a | c" }, () => Promise.resolve(1), undefined, env);
      program("kubectl", `cat '${LATE_POD}'`);
      await limitCell({ class: "C012", line: "a | d" }, () => Promise.resolve(1), undefined, env);
      const { records } = written();
      expect(records.map((one) => [one.state?.pods.length, one.stateError?.includes("no answer in 1000 ms")])).toEqual([[undefined, false], [undefined, true], [3, undefined]]);
    } finally {
      await capture.end();
    }
  });

  it("are not written at the rung container, and not when the run has no report", async () => {
    const { RIG_REPORT: _report, ...bare } = env;
    await limitCell({ class: "C013", line: "a" }, () => Promise.resolve(1), undefined, bare);
    await limitCell({ class: "C013", line: "a" }, () => Promise.resolve(1), undefined, { ...env, RIG_RUNG: "container" });
    expect(readdirSync(folder).filter((one) => one.endsWith(".json"))).toEqual([]);
  });

  it("have each event one time, from the start of the arm", () => {
    const [first] = latePod.events;
    if (first === undefined) throw new Error("The answer has events.");
    const all = newEventsOnly(latePod, new Set(), Date.parse("2026-12-30T00:50:02Z"));
    expect([all.events.length, all.images.length]).toEqual([11, 2]);
    expect(newEventsOnly(latePod, new Set([first.id]), 0).events).toHaveLength(10);
    const later = newEventsOnly(latePod, new Set(), Date.parse("2026-12-30T00:50:03Z"));
    expect([later.events, later.images, later.pods.length]).toEqual([[], [], 3]);
  });

  it("go into the artifact of the job, and are not a report of a probe", () => {
    const workflow = readFileSync(new URL("../../../../.github/workflows/rig.yml", import.meta.url), "utf8");
    const patterns = [...workflow.matchAll(/^\s+\$\{\{ runner\.temp \}\}\/(rig-c0\S+-kind\.json)$/gm)].map((one) => one[1] ?? "");
    expect(patterns).toHaveLength(1);
    const names = ["C013", "fleet", "scenario"].map((arm) => clusterRecordsPath("rig.json", arm));
    expect(names).toEqual(["rig-c013-cluster-kind.json", "rig-c000-fleet-cluster-kind.json", "rig-c000-scenario-cluster-kind.json"]);
    expect(names.filter((one) => !patterns.some((pattern) => matchesGlob(one, pattern)))).toEqual([]);
    const artifact = join(folder, "123", "rig-kind");
    mkdirSync(artifact, { recursive: true });
    writeFileSync(join(artifact, "rig-kind-report.json"), JSON.stringify({ startTime: Date.parse(AT) }));
    writeFileSync(join(artifact, "rig-c013-kind.json"), "[]");
    writeFileSync(join(artifact, "rig-c013-cluster-kind.json"), JSON.stringify({ format: CLUSTER_RECORDS_FORMAT, arm: "C013", records: [] }));
    expect([...readRunReports(join(folder, "123")).reports.keys()]).toEqual(["c013-kind"]);
  });

  it("tell why the server group did not start, at the limit and after it", async () => {
    const kind = kindRouteOf(env);
    if (kind === undefined) throw new Error("The test has a kind route.");
    await expect(untilFleetServes(kind, "127.0.0.1", [], env)).rejects.toThrow(/^The server group did not start\. .*; rig-fleet-6d7d974fd7-slcqf: not ready, phase Pending, no address, .*ContainerCreating/);
    expect(written().records.map((one) => [one.arm, one.cell, one.journals?.length])).toEqual([
      ["fleet", "the start of the server group", 1],
      ["fleet", "the server group after its failed start", 1],
    ]);
  });

  it("tell why the start of an arm failed, and are not there when it did not", async () => {
    expect(await recordFailure("C011", "the start of the arm", () => Promise.resolve(2), env)).toBe(2);
    expect(existsSync(clusterRecordsPath(join(folder, "rig.json"), "C011"))).toBe(false);
    await expect(recordFailure("C011", "the start of the arm", () => Promise.reject(new Error("no route")), env)).rejects.toThrow("no route");
    expect(written().records.map((one) => [one.cell, one.failure])).toEqual([["the start of the arm", "no route"]]);
  });
});
