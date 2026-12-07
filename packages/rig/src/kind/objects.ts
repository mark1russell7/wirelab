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
 */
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
                { name: "RECORDS", value: POD_RECORDS },
              ],
              ports: all.map((one) => ({ containerPort: one.proxy, protocol: "TCP" })),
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
      ports: settings.pairs.map((one) => ({ name: `p${String(one.proxy)}`, protocol: "TCP", port: one.proxy, targetPort: one.proxy, nodePort: one.proxy })),
    },
  };
  return [deployment, service];
}
