/**
 * The state of the cluster of the rung `kind` as data. It has the pods, the addresses of the Services, the events and
 * the use of each image. Each function here is a plain function of one answer of `kubectl get --output json`, with no process.
 *
 * The state tells why a pod does not serve. An example is a pod that has a node and has no complete sandbox after 25 s. The
 * writer of the records is `cluster-record.ts`, and the wait for a route that serves is in `route.ts`.
 *
 * The state has no environment value, no annotation and no field of a volume, because its records are public.
 */
import { arrayOf, booleanOf, fieldOf, numberOf, readRecord, recordOf, textOf, type Fields } from "@mark1russell7/optional/read";

/** The kinds that one read of the cluster gives, as an argument of `kubectl get`. */
export const STATE_KINDS = "pods,endpointslices,events";

/** One condition of a pod that is not true. */
export interface PodCondition {
  /** The type of the condition, for example `PodReadyToStartContainers`. */
  readonly type: string;
  /** The time of the last change of the condition. */
  readonly since?: string;
  readonly reason?: string;
  readonly message?: string;
}

/** One container of a pod. */
export interface ContainerState {
  readonly name: string;
  readonly image: string;
  readonly ready: boolean;
  readonly restarts: number;
  /** The state of the container. The value is `none` when the kubelet gave no state. */
  readonly state: "waiting" | "running" | "terminated" | "none";
  /** The reason of a container that waits or that ended, for example `ContainerCreating`. */
  readonly reason?: string;
  readonly message?: string;
  /** The start of a container that runs. */
  readonly startedAt?: string;
}

/** One pod. */
export interface PodState {
  readonly name: string;
  /** The value of the label `app`. */
  readonly app?: string;
  readonly phase: string;
  readonly ready: boolean;
  /** This value is true when Kubernetes deletes the pod. */
  readonly deleting: boolean;
  readonly node?: string;
  readonly address?: string;
  readonly created?: string;
  /** The time when the pod got its node. */
  readonly scheduledAt?: string;
  /** The time when the pod became ready. A pod that is not ready has no such time. */
  readonly readyAt?: string;
  /** The conditions that are not true, in the order of the API. */
  readonly missing: readonly PodCondition[];
  readonly containers: readonly ContainerState[];
}

/** One address behind a Service. */
export interface ServiceAddress {
  readonly address: string;
  readonly ready: boolean;
  /** The name of the pod of the address. */
  readonly pod?: string;
}

/** The addresses behind one Service, from its EndpointSlices. */
export interface ServiceState {
  readonly service: string;
  readonly addresses: readonly ServiceAddress[];
}

/** One event of the cluster. */
export interface ClusterEvent {
  /** The id of the event and its version. An event that comes again has a new version. */
  readonly id: string;
  readonly type: string;
  readonly reason: string;
  /** The kind and the name of the object of the event, for example `Pod/rig-proxy-1`. */
  readonly object: string;
  readonly message: string;
  readonly count: number;
  readonly first?: string;
  readonly last?: string;
}

/** How a container got its image. */
export type ImageSource = "on the node" | "pulled" | "pull failed";

/** One use of an image by a container. */
export interface ImageUse {
  readonly pod: string;
  readonly image: string;
  readonly source: ImageSource;
  readonly at?: string;
  /** The time of the pull in ms. An image that is on the node has no pull. */
  readonly pullMs?: number;
}

/** The state of the cluster at one time. */
export interface ClusterState {
  readonly pods: readonly PodState[];
  readonly services: readonly ServiceState[];
  readonly events: readonly ClusterEvent[];
  readonly images: readonly ImageUse[];
}

/** This function gives `record` with no field that is undefined. */
function filled<T extends object>(record: { readonly [Key in keyof T]: T[Key] | undefined }): T {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T;
}

/** This function gives the objects of the list field `key`. A value with no such list gives an empty list. */
const listOf = (value: unknown, key: string): readonly Fields[] => arrayOf(value, key, readRecord) ?? [];

/** This function gives the state of one container. The status can be absent before the kubelet knows the pod. */
function containerOf(spec: Fields, statuses: readonly Fields[]): ContainerState {
  const name = textOf(spec, "name") ?? "";
  const status = statuses.find((one) => textOf(one, "name") === name);
  const states = recordOf(status, "state");
  const state = (["waiting", "running", "terminated"] as const).find((one) => recordOf(states, one) !== undefined) ?? "none";
  const facts = recordOf(states, state);
  return filled<ContainerState>({
    name,
    image: textOf(spec, "image") ?? "",
    ready: booleanOf(status, "ready") === true,
    restarts: numberOf(status, "restartCount") ?? 0,
    state,
    reason: textOf(facts, "reason"),
    message: textOf(facts, "message"),
    startedAt: textOf(facts, "startedAt"),
  });
}

/** This function gives the state of one pod. */
function podOf(object: Fields): PodState {
  const metadata = recordOf(object, "metadata");
  const spec = recordOf(object, "spec");
  const status = recordOf(object, "status");
  const conditions = listOf(status, "conditions");
  /** This function gives the time when the condition `type` became true. */
  const trueSince = (type: string): string | undefined => textOf(conditions.find((one) => textOf(one, "type") === type && textOf(one, "status") === "True"), "lastTransitionTime");
  return filled<PodState>({
    name: textOf(metadata, "name") ?? "",
    app: textOf(recordOf(metadata, "labels"), "app"),
    phase: textOf(status, "phase") ?? "Unknown",
    ready: conditions.some((one) => textOf(one, "type") === "Ready" && textOf(one, "status") === "True"),
    deleting: textOf(metadata, "deletionTimestamp") !== undefined,
    node: textOf(spec, "nodeName"),
    address: textOf(status, "podIP"),
    created: textOf(metadata, "creationTimestamp"),
    scheduledAt: trueSince("PodScheduled"),
    readyAt: trueSince("Ready"),
    missing: conditions
      .filter((one) => textOf(one, "status") !== "True")
      .map((one) => filled<PodCondition>({ type: textOf(one, "type") ?? "", since: textOf(one, "lastTransitionTime"), reason: textOf(one, "reason"), message: textOf(one, "message") })),
    containers: listOf(spec, "containers").map((one) => containerOf(one, listOf(status, "containerStatuses"))),
  });
}

/** This function gives the addresses of each Service of `slices`. A Service can have more than one EndpointSlice. */
function servicesOf(slices: readonly Fields[]): ServiceState[] {
  const services = new Map<string, ServiceAddress[]>();
  for (const slice of slices) {
    const service = textOf(recordOf(recordOf(slice, "metadata"), "labels"), "kubernetes.io/service-name");
    if (service === undefined) continue;
    const addresses = listOf(slice, "endpoints").flatMap((one) =>
      (arrayOf(one, "addresses", (address) => (typeof address === "string" ? address : undefined)) ?? []).map((address) =>
        // The API tells that an absent value of `ready` is the value true.
        filled<ServiceAddress>({ address, ready: booleanOf(recordOf(one, "conditions"), "ready") !== false, pod: textOf(recordOf(one, "targetRef"), "name") }),
      ),
    );
    services.set(service, [...(services.get(service) ?? []), ...addresses]);
  }
  return [...services].map(([service, addresses]) => ({ service, addresses }));
}

/** This function gives one event. An event of the scheduler has the field `eventTime` in place of the two other times. */
function eventOf(object: Fields): ClusterEvent {
  const metadata = recordOf(object, "metadata");
  const about = recordOf(object, "involvedObject");
  const time = textOf(object, "eventTime") ?? textOf(metadata, "creationTimestamp");
  return filled<ClusterEvent>({
    id: `${textOf(metadata, "uid") ?? textOf(metadata, "name") ?? ""}@${textOf(metadata, "resourceVersion") ?? ""}`,
    type: textOf(object, "type") ?? "Normal",
    reason: textOf(object, "reason") ?? "",
    object: `${textOf(about, "kind") ?? ""}/${textOf(about, "name") ?? ""}`,
    message: textOf(object, "message") ?? "",
    count: numberOf(object, "count") ?? 1,
    first: textOf(object, "firstTimestamp") ?? time,
    last: textOf(object, "lastTimestamp") ?? time,
  });
}

/** The units of a duration of the kubelet, in ms. The kubelet writes the form of Go, for example `1m2.5s` or `350ms`. */
const UNIT_MS: Readonly<Record<string, number>> = { h: 3_600_000, m: 60_000, s: 1_000, ms: 1 };

/** This function gives the ms of the duration `text`, or undefined when the text is not a duration. */
function durationMs(text: string): number | undefined {
  if (!/^(?:\d+(?:\.\d+)?(?:ms|[hms]))+$/.test(text)) return undefined;
  const parts = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|[hms])/g)];
  return Math.round(parts.reduce((sum, [, count, unit]) => sum + Number(count) * (UNIT_MS[unit ?? ""] ?? 0), 0));
}

/** This function gives the use of an image that `event` tells about, or no use. */
function imageUseOf({ object, message, reason, last }: ClusterEvent): ImageUse[] {
  const image = /image "([^"]+)"/.exec(message)?.[1];
  if (image === undefined || !object.startsWith("Pod/")) return [];
  const use = (source: ImageSource, pullMs?: number): ImageUse[] => [filled<ImageUse>({ pod: object.slice("Pod/".length), image, source, at: last, pullMs })];
  if (reason === "Pulled" && message.includes("already present on machine")) return use("on the node");
  if (reason === "Pulled") return use("pulled", durationMs(/ in ([\d.hms]+)/.exec(message)?.[1] ?? ""));
  return ["Failed", "ErrImageNeverPull", "BackOff"].includes(reason) ? use("pull failed") : [];
}

/** This function gives each use of an image that `events` tell about, in order. */
export const imageUsesOf = (events: readonly ClusterEvent[]): ImageUse[] => events.flatMap(imageUseOf);

/** This function gives the state of the cluster from `answer`, the output of `kubectl get <STATE_KINDS> --output json`. */
export function clusterStateOf(answer: string): ClusterState {
  const parsed: unknown = JSON.parse(answer);
  if (!Array.isArray(fieldOf(parsed, "items"))) throw new Error("The answer of kubectl is not a list of objects.");
  const items = listOf(parsed, "items");
  const ofKind = (kind: string): readonly Fields[] => items.filter((one) => textOf(one, "kind") === kind);
  const events = ofKind("Event").map(eventOf);
  return { pods: ofKind("Pod").map(podOf), services: servicesOf(ofKind("EndpointSlice")), events, images: imageUsesOf(events) };
}

/** This function gives the time in seconds between `from` and `to`, or undefined when one of them is absent. */
export function secondsBetween(from: string | undefined, to: string | undefined): number | undefined {
  if (from === undefined || to === undefined) return undefined;
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) ? ms / 1000 : undefined;
}

/** This function tells in one line why the pod `pod` does not serve at the time `at`, or that it serves. */
export function podLine(pod: PodState, at: string): string {
  const waits = pod.containers.filter((one) => !one.ready).map((one) => `${one.name} is ${one.state}${one.reason === undefined ? "" : ` (${one.reason})`}`);
  const age = secondsBetween(pod.scheduledAt, at);
  return [
    `${pod.name}: ${pod.deleting ? "Kubernetes deletes it" : pod.ready ? "ready" : "not ready"}`,
    `phase ${pod.phase}`,
    pod.address === undefined ? "no address" : `address ${pod.address}`,
    age === undefined ? "no node" : `on its node for ${age.toFixed(0)} s`,
    ...waits,
    ...(pod.missing.length === 0 ? [] : [`not true: ${pod.missing.map((one) => one.type).join(" ")}`]),
  ].join(", ");
}

/**
 * This function tells why the Service `service` does not send a connection to a pod that serves, or gives undefined when
 * it does. The Service has the name of the label `app` of its pods. One pod is ready and stays, and the Service has the
 * address of that pod only. A pod that Kubernetes deletes can still accept a connection, so it does not serve.
 */
export function notServing(state: ClusterState, service: string, at: string): string | undefined {
  const pods = state.pods.filter((one) => one.app === service);
  const serving = pods.filter((one) => one.ready && !one.deleting);
  const lines = pods.length === 0 ? "It has no pod." : `${pods.map((one) => podLine(one, at)).join("; ")}.`;
  if (serving.length !== 1) return `${String(serving.length)} pods of ${service} serve. ${lines}`;
  const addresses = (state.services.find((one) => one.service === service)?.addresses ?? []).filter((one) => one.ready).map((one) => one.address);
  if (addresses.length === 1 && addresses[0] === serving[0]?.address) return undefined;
  return `The Service ${service} has the ready addresses "${addresses.join(" ")}". ${lines}`;
}
