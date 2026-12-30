/**
 * The Kubernetes objects of the fault proxy of the rung `kind`. The proxy is the fault proxy of the rung `container`
 * (`src/container/fault-proxy.ts`), with the same plan. Here it operates in a pod of a Deployment with one replica. A
 * Service of type NodePort sends each port of the route to the pod.
 *
 * The Service gives each proxy port as its node port. Thus the client connects to the address of a node at the port of
 * the route. The rules of kube-proxy then send the connection to the pod that serves at that time.
 *
 * The pod has one more pair of ports than the route: the readiness probe connects to it. The route does not lease this
 * pair, so the probe does not reach the peer of a case.
 *
 * The peers with a script operate in a pod of their own (`peerObjects`). The proxy connects to them at the address of a
 * Service of type ClusterIP. The test process sends each script to the control server at one node port.
 */
import { PEER_CLI } from "../container/peer-container.ts";
import type { PortPair } from "../container/ports.ts";

/** The name of the Deployment and of the Service, and the value of the label `app` of each pod. */
export const PROXY_APP = "rig-proxy";

/** The label selector of the pods of the proxy. */
export const PROXY_SELECTOR: string = `app=${PROXY_APP}`;

/** The folder of the records in the pod. A deletion of the pod deletes it. */
export const POD_RECORDS = "/records";

/** The settings of the objects of the proxy. */
export interface ProxySettings {
  /** The tag of the image of the proxy. Each node has it already, so no node pulls it. */
  readonly image: string;
  /** The address of the host of the scripted peers, as the pod sees it. */
  readonly peerHost: string;
  /** The pairs of the route, in order. */
  readonly pairs: readonly PortPair[];
  /** The route to the peers in a pod of their own. */
  readonly scripts: ScriptSettings;
}

/** The part of the route that goes to the peers in a pod of their own. */
export interface ScriptSettings {
  /** The address of the Service of the peers, as the pod of the proxy sees it. */
  readonly peerHost: string;
  /** The pairs of this part, in order. */
  readonly pairs: readonly PortPair[];
}

/** The name of the Deployment and of the Service of the peers with a script, and the label `app` of their pod. */
export const PEER_APP = "rig-peer";

/** The name of the Service of the control server of the peers. */
export const PEER_CONTROL_SERVICE = "rig-peer-control";

/** The port of the control server in the pod of the peers. */
export const PEER_CONTROL_PORT = 9190;

/**
 * This function gives the Deployment and the two Services of the peers with a script. The first Service has an address in
 * the cluster and the ports `peers`. The second Service gives the control server as the node port `controlNodePort`.
 */
export function peerObjects(settings: { readonly image: string; readonly peers: readonly number[]; readonly controlNodePort: number }): unknown[] {
  const labels = { app: PEER_APP };
  const deployment = {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: PEER_APP, labels },
    spec: {
      replicas: 1,
      selector: { matchLabels: labels },
      template: {
        metadata: { labels },
        spec: {
          containers: [
            {
              name: "peer",
              image: settings.image,
              imagePullPolicy: "Never",
              command: ["node", PEER_CLI, "--host", "0.0.0.0", "--port", String(PEER_CONTROL_PORT)],
              ports: [{ containerPort: PEER_CONTROL_PORT, protocol: "TCP" }],
              readinessProbe: { tcpSocket: { port: PEER_CONTROL_PORT }, periodSeconds: 1, failureThreshold: 1 },
            },
          ],
        },
      },
    },
  };
  const peers = {
    apiVersion: "v1",
    kind: "Service",
    metadata: { name: PEER_APP, labels },
    spec: { type: "ClusterIP", selector: labels, ports: settings.peers.map((port) => ({ name: `p${String(port)}`, protocol: "TCP", port, targetPort: port })) },
  };
  const control = {
    apiVersion: "v1",
    kind: "Service",
    metadata: { name: PEER_CONTROL_SERVICE, labels },
    spec: { type: "NodePort", selector: labels, ports: [{ name: "control", protocol: "TCP", port: PEER_CONTROL_PORT, targetPort: PEER_CONTROL_PORT, nodePort: settings.controlNodePort }] },
  };
  return [deployment, peers, control];
}

/** This function gives the range text of `ports`, for example 30200-30231. The ports are consecutive. */
function rangeOf(ports: readonly number[]): string {
  const first = ports[0];
  const last = ports.at(-1);
  if (first === undefined || last === undefined) throw new Error("The route of the rung kind has no pair.");
  ports.forEach((port, at) => {
    if (port !== first + at) throw new Error(`The ports of the route are not consecutive at ${String(port)}.`);
  });
  return `${String(first)}-${String(last)}`;
}

/** This function gives the pair of the readiness probe: the pair after the last pair of the route. */
export function probePair(pairs: readonly PortPair[]): PortPair {
  const last = pairs.at(-1);
  if (last === undefined) throw new Error("The route of the rung kind has no pair.");
  return { proxy: last.proxy + 1, peer: last.peer + 1 };
}

/**
 * This function gives the Deployment and the Service of the proxy. The pod shares one process namespace, so the pause
 * container is process 1 and `node` stops at the signal TERM. A deletion of the pod thus closes each connection at once.
 */
export function proxyObjects(settings: ProxySettings): unknown[] {
  const probe = probePair(settings.pairs);
  const all = [...settings.pairs, probe];
  const { scripts } = settings;
  const served = [...settings.pairs, ...scripts.pairs];
  const labels = { app: PROXY_APP };
  const deployment = {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: PROXY_APP, labels },
    spec: {
      replicas: 1,
      selector: { matchLabels: labels },
      template: {
        metadata: { labels },
        spec: {
          shareProcessNamespace: true,
          terminationGracePeriodSeconds: 5,
          containers: [
            {
              name: "proxy",
              image: settings.image,
              imagePullPolicy: "Never",
              env: [
                { name: "PEER_HOST", value: settings.peerHost },
                { name: "PEER_PORTS", value: rangeOf(all.map((one) => one.peer)) },
                { name: "PROXY_PORTS", value: rangeOf(all.map((one) => one.proxy)) },
                { name: "SCRIPT_PEER_HOST", value: scripts.peerHost },
                { name: "SCRIPT_PEER_PORTS", value: rangeOf(scripts.pairs.map((one) => one.peer)) },
                { name: "SCRIPT_PROXY_PORTS", value: rangeOf(scripts.pairs.map((one) => one.proxy)) },
                { name: "RECORDS", value: POD_RECORDS },
              ],
              ports: [...all, ...scripts.pairs].map((one) => ({ containerPort: one.proxy, protocol: "TCP" })),
              readinessProbe: { tcpSocket: { port: probe.proxy }, periodSeconds: 1, failureThreshold: 1 },
              volumeMounts: [{ name: "records", mountPath: POD_RECORDS }],
            },
          ],
          volumes: [{ name: "records", emptyDir: {} }],
        },
      },
    },
  };
  const service = {
    apiVersion: "v1",
    kind: "Service",
    metadata: { name: PROXY_APP, labels },
    spec: {
      type: "NodePort",
      selector: labels,
      ports: served.map((one) => ({ name: `p${String(one.proxy)}`, protocol: "TCP", port: one.proxy, targetPort: one.proxy, nodePort: one.proxy })),
    },
  };
  return [deployment, service];
}
