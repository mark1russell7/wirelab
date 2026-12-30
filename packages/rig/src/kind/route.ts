/**
 * The route of the rung `kind`, as the test process sees it. The route of the rung `container` (`containerRouteOf`)
 * gives the pairs of ports and the address of the proxy. This module adds the cut of the rung: a deletion of the pod of
 * the proxy. Kubernetes stops the process of the pod, so each connection through it ends. The ReplicaSet then starts
 * a new pod, and the Service sends new connections to it when it is ready.
 *
 * The close of a connection can stay out. When the network of the pod is gone before its last packet arrives, no host
 * sends that packet again. A client that sends no data then keeps an open socket for ever. Thus the cut waits for the
 * end of the pod, and then it resets each connection of this process that the pod did not close.
 *
 * The module keeps a record of each cut: the name of the pod that each deletion removed. It also keeps the time of each
 * wait for a route that serves, for the records of the cluster (`cluster-record.ts`).
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { errorMessage } from "@mark1russell7/text";
import { runCommand } from "@procedures/shell/command";
import { observeWork } from "../check-telemetry.ts";
import { heldRouteSockets, noteRouteEvent, resetRouteSockets } from "../route-events.ts";
import { clusterStateOf, notServing, type ClusterState } from "./cluster-state.ts";
import { POD_RECORDS, PROXY_APP, PROXY_SELECTOR } from "./objects.ts";

/** The kind route: the kubectl program and the kubeconfig of the cluster. */
export interface KindRoute {
  readonly kubectl: string;
  readonly kubeconfig: string;
}

/** This function gives the kind route of `env`, or undefined when `RIG_RUNG` is not `kind`. */
export function kindRouteOf(env: Readonly<Record<string, string | undefined>>): KindRoute | undefined {
  if (env["RIG_RUNG"] !== "kind") return undefined;
  const kubectl = env["RIG_KIND_KUBECTL"];
  const kubeconfig = env["RIG_KIND_KUBECONFIG"];
  if (kubectl === undefined || kubectl === "" || kubeconfig === undefined || kubeconfig === "") {
    throw new Error("RIG_RUNG is kind, so RIG_KIND_KUBECTL and RIG_KIND_KUBECONFIG need values too.");
  }
  return { kubectl, kubeconfig };
}

/** The largest output of one kubectl command. The records of a whole run stay below it. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** The names of the pods that the cuts of this process deleted, in order. */
const cuts: string[] = [];

/** This function gives the names of the pods that the cuts of this process deleted, in order. */
export function kindCuts(): readonly string[] {
  return [...cuts];
}

/** This function starts kubectl on the route with `args` and the text `input` on its standard input, and gives its output. */
export function kubectl(route: KindRoute, args: readonly string[], input?: string): string {
  const io = input === undefined ? { stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"] } : { input };
  return execFileSync(route.kubectl, ["--kubeconfig", route.kubeconfig, ...args], { encoding: "utf8", timeout: 30_000, maxBuffer: MAX_OUTPUT_BYTES, ...io });
}

/**
 * This function reads the state of the cluster of the route: the objects of `kinds`, a list as in `STATE_KINDS`. The
 * process does other work in that time. A read that takes longer than `limitMs` is an error.
 */
export async function readClusterState(route: KindRoute, kinds: string, limitMs = 30_000): Promise<ClusterState> {
  const args = ["--kubeconfig", route.kubeconfig, "get", kinds, "--output", "json"];
  const { success, stdout, stderr, timedOut, error } = await runCommand(route.kubectl, { args, timeout: limitMs, maxOutputBytes: MAX_OUTPUT_BYTES });
  if (!success) throw new Error(`kubectl get ${kinds} failed: ${timedOut === true ? `no answer in ${String(limitMs)} ms` : (error ?? stderr.trim())}`);
  recordAnswer(kinds, stdout);
  return clusterStateOf(stdout);
}

/**
 * This function writes one answer of kubectl beside the reports, as the fixture of the tests. It is temporary: the next
 * commit has the fixture and removes this function. An answer with a pod that Kubernetes deletes replaces the first one.
 */
function recordAnswer(kinds: string, answer: string): void {
  const report = process.env["RIG_REPORT"];
  if (process.env["RIG_RUNG"] !== "kind" || report === undefined || report === "") return;
  const path = `${report.replace(/\.json$/, "")}-c000-answer-${kinds.includes("events") ? "cell" : "wait"}-kind.json`;
  if (existsSync(path) && !answer.includes('"deletionTimestamp"')) return;
  writeFileSync(path, answer);
}

/** This function gives each pod of the proxy: its name as `pod/<name>`, its ready state, and if Kubernetes deletes it. */
export function proxyPods(route: KindRoute): { readonly name: string; readonly ready: boolean; readonly deleting: boolean }[] {
  const { pods } = clusterStateOf(kubectl(route, ["get", "pods", "--selector", PROXY_SELECTOR, "--output", "json"]));
  return pods.map(({ name, ready, deleting }) => ({ name: `pod/${name}`, ready, deleting }));
}

/** This function gives the one pod that serves the proxy as `pod/<name>`. It throws when no pod or two pods serve. */
export function servingPod(route: KindRoute): string {
  const serving = proxyPods(route).filter((one) => one.ready && !one.deleting);
  const pod = serving[0];
  if (serving.length !== 1 || pod === undefined) throw new Error(`The rung kind needs one pod that serves the proxy. The cluster has ${String(serving.length)}.`);
  return pod.name;
}

/** This function gives the text of the file `name` of the records in the pod that serves the proxy. */
export function podRecordText(route: KindRoute, name: string): string {
  return kubectl(route, ["exec", servingPod(route), "--", "sh", "-c", `cat ${POD_RECORDS}/${name} 2>/dev/null || true`]);
}

/** This function gives the count of the lines of each file of `names` in the pod that serves the proxy, in order. */
export function podRecordCounts(route: KindRoute, names: readonly string[]): number[] {
  const text = kubectl(route, ["exec", servingPod(route), "--", "sh", "-c", names.map((name) => `cat ${POD_RECORDS}/${name} 2>/dev/null | wc -l`).join("; ")]);
  const counts = text.trim().split(/\s+/).map(Number);
  if (counts.length !== names.length || counts.some((one) => !Number.isInteger(one))) throw new Error(`The counts of the records are not numbers: "${text.trim()}".`);
  return counts;
}

/** The limit of the wait for the end of a pod, in seconds. It is the limit of each other kubectl command. */
const POD_END_LIMIT_S = 30;

/**
 * The longest time in ms from a cut to the close of each old connection. When the pod does not close a connection, the
 * cut resets it after the end of the pod. A case that waits for the close needs this limit or a longer one.
 */
export const CUT_CLOSE_LIMIT_MS: number = (POD_END_LIMIT_S + 5) * 1000;

/** This function waits until the cluster has no pod `pod`. A pod that is gone already is not an error. */
function podGone(route: KindRoute, pod: string): Promise<void> {
  const args = ["--kubeconfig", route.kubeconfig, "wait", "--for=delete", pod, `--timeout=${String(POD_END_LIMIT_S)}s`];
  return new Promise((resolve, reject) => {
    execFile(route.kubectl, args, { encoding: "utf8", timeout: CUT_CLOSE_LIMIT_MS }, (error, _stdout, stderr) => {
      if (error === null || /not ?found/i.test(stderr)) resolve();
      else reject(new Error(`${pod} did not end: ${stderr.trim() || error.message}`));
    });
  });
}

/** One cut of the route. */
export interface PodCut {
  /** The name of the pod that the cut deletes, as `pod/<name>`. */
  readonly pod: string;
  /**
   * The count of the connections that the cut reset after the end of the pod. A connection that the pod closed is not
   * in the count. The value is undefined when the pod did not end. The promise does not reject.
   */
  readonly reset: Promise<number | undefined>;
}

/**
 * This function deletes the pod that serves the proxy, and does not wait for the end of the pod. It adds the name of
 * the pod to the record of the cuts. A pod that Kubernetes deletes already is not a candidate. The Deployment has one
 * replica, so one pod serves.
 *
 * Each connection of the route from before the cut goes through that pod. After the end of the pod, the function resets
 * the ones that did not close, at the client and at the peer. A connection from after the cut stays.
 */
export function cutProxyPod(route: KindRoute): PodCut {
  const pod = servingPod(route);
  const before = heldRouteSockets();
  kubectl(route, ["delete", pod, "--wait=false"]);
  cuts.push(pod);
  noteRouteEvent("pod", `the cut deleted ${pod}`);
  const reset = observeWork("pod-cut", { "k8s.pod.name": pod.slice("pod/".length) }, async (span) => {
    await podGone(route, pod);
    const count = resetRouteSockets(before);
    span.setAttribute("rig.cut.reset", count);
    noteRouteEvent("pod", `${pod} ended, and the cut reset ${String(count)} of its connections that did not close`);
    return count;
  }).catch((error: unknown) => {
    noteRouteEvent("pod", errorMessage(error));
    return undefined;
  });
  return { pod, reset };
}

/** This function tries one TCP connection to `host:port`, and gives true when it opens in `limitMs`. */
function tcpOpens(host: string, port: number, limitMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (opened: boolean): void => {
      socket.destroy();
      resolve(opened);
    };
    socket.setTimeout(limitMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** This function tries a TCP connection to `host:port` until one opens. It gives false when the time `end` comes first. */
async function opensBefore(host: string, port: number, end: number): Promise<boolean> {
  while (!(await tcpOpens(host, port, Math.min(1_000, Math.max(1, end - Date.now()))))) {
    if (Date.now() >= end) return false;
    await delay(200);
  }
  return true;
}

/**
 * This function waits until a TCP connection to `host:port` opens. A try gets a refusal, or no answer in 1 s. The
 * function tries again each 200 ms. It throws when `limitMs` passes first. The connection sends no byte, so a WebSocket
 * peer gets no upgrade from it.
 *
 * A connection that opens tells only that some process listens. After a cut, the process of the old pod can still accept
 * a connection while it stops. Thus only a route with no cut before it uses this function alone. After a cut, use
 * `untilRouteServes`.
 */
export async function untilServed(host: string, port: number, limitMs: number): Promise<void> {
  if (!(await opensBefore(host, port, Date.now() + limitMs))) throw new Error(`The route did not serve ${host}:${String(port)} in ${String(limitMs)} ms.`);
}

/** One wait for a route that serves. */
export interface RouteWait {
  /** The port of the proxy. */
  readonly port: number;
  /** The time of the wait in ms. */
  readonly ms: number;
}

/** The waits that no record has yet, in order. */
const waits: RouteWait[] = [];

/** This function gives the waits since its last call, in order. */
export function takeRouteWaits(): RouteWait[] {
  return waits.splice(0);
}

/** This function tells why the route does not serve, or gives undefined when it does. A failed read is a reason too. */
async function whyNotServing(route: KindRoute, limitMs: number): Promise<string | undefined> {
  try {
    return notServing(await readClusterState(route, "pods,endpointslices", limitMs), PROXY_APP, new Date().toISOString());
  } catch (error) {
    return errorMessage(error);
  }
}

/**
 * This function waits until the route serves `host:port` through a pod that stays. It waits for three states in order.
 * One pod of the proxy is ready and Kubernetes does not delete it. The Service has the address of that pod only. A TCP
 * connection opens. The first two states come from the API of the cluster, so the pod of a cut cannot give them.
 * The last state comes from the rules of kube-proxy, which follow the address some time later. In that time the rules can
 * still send a connection to the old pod. Its process ended before the new pod was ready, because the process ends some
 * milliseconds after the signal. Thus no process accepts that connection, and the function tries again.
 *
 * The function reads the state again each 250 ms, also after a read that fails. When `limitMs` passes first, it throws an error with the state of
 * each pod of the proxy.
 */
export async function untilRouteServes(route: KindRoute, host: string, port: number, limitMs: number): Promise<void> {
  await observeWork("route-wait", { "rig.port": port }, async (span) => {
    const start = Date.now();
    const end = start + limitMs;
    const late = (why: string): Error => new Error(`The route did not serve ${host}:${String(port)} in ${String(limitMs)} ms. ${why}`);
    for (;;) {
      const why = await whyNotServing(route, Math.max(1_000, end - Date.now()));
      if (why === undefined) break;
      if (Date.now() >= end) throw late(why);
      await delay(250);
    }
    if (!(await opensBefore(host, port, end))) throw late("One pod is ready and the Service has its address, but no TCP connection opened.");
    const ms = Date.now() - start;
    waits.push({ port, ms });
    span.setAttribute("rig.route.wait_ms", ms);
    noteRouteEvent("pod", `the route served the port ${String(port)} of the proxy after ${String(ms)} ms`);
  });
}
