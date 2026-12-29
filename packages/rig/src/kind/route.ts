/**
 * The route of the rung `kind`, as the test process sees it. The route of the rung `container` (`containerRouteOf`)
 * gives the pairs of ports and the address of the proxy. This module adds the cut of the rung: a deletion of the pod of
 * the proxy. Kubernetes stops the process of the pod, so each connection through it closes. The ReplicaSet then starts
 * a new pod, and the Service sends new connections to it when it is ready.
 *
 * The module keeps a record of each cut: the name of the pod that each deletion removed.
 */
import { execFileSync } from "node:child_process";
import { connect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { POD_RECORDS, PROXY_SELECTOR } from "./objects.ts";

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

/** This function gives each pod of the proxy: its name as `pod/<name>`, its ready state, and if Kubernetes deletes it. */
export function proxyPods(route: KindRoute): { readonly name: string; readonly ready: boolean; readonly deleting: boolean }[] {
  const text = kubectl(route, ["get", "pods", "--selector", PROXY_SELECTOR, "--output", "json"]);
  const list = JSON.parse(text) as {
    items: { metadata: { name: string; deletionTimestamp?: string }; status: { conditions?: { type: string; status: string }[] } }[];
  };
  return list.items.map((one) => ({
    name: `pod/${one.metadata.name}`,
    ready: one.status.conditions?.some((condition) => condition.type === "Ready" && condition.status === "True") === true,
    deleting: one.metadata.deletionTimestamp !== undefined,
  }));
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

/**
 * This function deletes the pod that serves the proxy, and does not wait for the end of the pod. It adds the name of
 * the pod to the record of the cuts. A pod that Kubernetes deletes already is not a candidate. The Deployment has one
 * replica, so one pod serves.
 */
export function cutProxyPod(route: KindRoute): void {
  const pod = servingPod(route);
  kubectl(route, ["delete", pod, "--wait=false"]);
  cuts.push(pod);
}

/** This function waits until one pod serves the proxy: it is ready, and Kubernetes does not delete it. */
export async function untilOnePodServes(route: KindRoute, limitMs: number): Promise<void> {
  const end = Date.now() + limitMs;
  while (proxyPods(route).filter((one) => one.ready && !one.deleting).length !== 1) {
    if (Date.now() >= end) throw new Error(`No pod served the proxy in ${String(limitMs)} ms.`);
    await delay(250);
  }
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

/**
 * This function waits until the route serves `host:port` again after a cut. A try in the gap gets a refusal, or no
 * answer in 1 s. The function tries again each 200 ms. It throws when `limitMs` passes first.
 *
 * A TCP connection that opens comes to the proxy of a new pod, and the proxy connects to the peer. The connection
 * sends no byte, so a WebSocket peer gets no upgrade from it.
 */
export async function untilServed(host: string, port: number, limitMs: number): Promise<void> {
  const end = Date.now() + limitMs;
  while (!(await tcpOpens(host, port, Math.min(1_000, Math.max(1, end - Date.now()))))) {
    if (Date.now() >= end) throw new Error(`The route did not serve ${host}:${String(port)} in ${String(limitMs)} ms.`);
    await delay(200);
  }
}
