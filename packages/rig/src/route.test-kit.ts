/**
 * A route with a fault proxy in the test process, for the unit tests of the route. A relay is in the place of the proxy,
 * and a small program is in the place of kubectl. Thus a test sets the order of the end of a pod and the close of its
 * connections, with no container and no cluster.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROXY_APP } from "./kind/objects.ts";

/** A route in the test process. */
export interface TestRoute {
  /** The variables of the route, as the workflow sets them. */
  readonly env: Readonly<Record<string, string>>;
  /** The port of the proxy of the first pair. */
  readonly proxyPort: number;
  /** The port of the peer of the first pair. */
  readonly peerPort: number;
  /** This function stops the relay and removes the folder of the route. */
  readonly close: () => Promise<void>;
}

/** The end of the old pod. */
export type PodEnd = "ends" | "ends late" | "stays";

/** The options of a route in the test process. */
export interface TestRouteOptions {
  /**
   * The value `ends` is a pod that ends at once, and `ends late` is a pod that ends after 2.5 s. The value `stays` is a
   * pod that does not end before the limit of kubectl.
   */
  readonly pod?: PodEnd;
  /**
   * The time in seconds from the cut to the ready state of the new pod. The default is 0. In that time the port of the
   * proxy still accepts a connection and gives no answer on it. The process of a pod does the same while it stops.
   */
  readonly newPodAfterS?: number;
  /** The count of the pairs of the route. A process takes each pair one time, so each peer needs one. The default is 1. */
  readonly pairs?: number;
}

/** The ready state of a pod in the answer of the program in the place of kubectl. */
type PodStage = "ready" | "starts" | "stops";

/** This function gives one pod of the proxy as kubectl gives it, with the fields that the route reads. */
const podObject = (name: string, stage: PodStage): unknown => ({
  kind: "Pod",
  metadata: { name, labels: { app: PROXY_APP }, ...(stage === "stops" ? { deletionTimestamp: "2026-12-30T00:48:45Z" } : {}) },
  spec: { nodeName: "rig-node", containers: [{ name: "proxy", image: "rig-proxy:test" }] },
  status: {
    phase: stage === "starts" ? "Pending" : "Running",
    ...(stage === "starts" ? {} : { podIP: name === "old" ? "10.244.1.19" : "10.244.1.20" }),
    conditions: [{ type: "Ready", status: stage === "starts" ? "False" : "True" }],
  },
});

/** This function gives the EndpointSlice of the proxy with the address of the pod `pod`, or with no address. */
const sliceObject = (pod?: "old" | "new"): unknown => ({
  kind: "EndpointSlice",
  metadata: { name: `${PROXY_APP}-1`, labels: { "kubernetes.io/service-name": PROXY_APP } },
  endpoints: pod === undefined ? [] : [{ addresses: [pod === "old" ? "10.244.1.19" : "10.244.1.20"], conditions: { ready: true }, targetRef: { kind: "Pod", name: pod } }],
});

/** This function starts `server` on the port `port`, or on a free port for the port 0. It gives the port. */
async function listenOn(server: Server, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return (server.address() as AddressInfo).port;
}

/** This function stops `server`. A server that does not listen is not an error. */
const stop = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

/**
 * This function starts the servers `servers` on consecutive free ports, as a route has them. It gives the first port.
 * When another program has one of the next ports, the function starts again at a different port.
 */
async function listenInRow(servers: readonly Server[]): Promise<number> {
  for (let left = 20; ; left--) {
    try {
      let first = 0;
      for (const [at, server] of servers.entries()) {
        const port = await listenOn(server, at === 0 ? 0 : first + at);
        if (at === 0) first = port;
      }
      return first;
    } catch (error) {
      await Promise.all(servers.map(stop));
      if (left === 0) throw error;
    }
  }
}

/**
 * This function gives the text of a program with the commands `get`, `delete` and `wait` of kubectl. The program makes
 * the file `cut` at the first `delete`, and the file `cut.new` when the new pod is ready. Then the pod `old` is gone and
 * the pod `new` serves. Each answer of `get` has the pods and the EndpointSlice, for each kind that a caller asks for.
 */
function kubectlProgram(cut: string, pod: PodEnd, newPodAfterS: number): string {
  const list = (...items: readonly unknown[]): string => JSON.stringify({ kind: "List", items });
  const waits: Readonly<Record<PodEnd, string>> = {
    ends: "exit 0",
    "ends late": "sleep 2.5",
    stays: "echo 'error: timed out waiting for the condition on pods/old' >&2; exit 1",
  };
  const ready = newPodAfterS === 0 ? `: > '${cut}.new'` : `(sleep ${String(newPodAfterS)}; : > '${cut}.new') >/dev/null 2>&1 &`;
  return `#!/bin/sh
case "$3" in
get)
  if [ -e '${cut}.new' ]; then echo '${list(podObject("new", "ready"), sliceObject("new"))}'
  elif [ -e '${cut}' ]; then echo '${list(podObject("old", "stops"), podObject("new", "starts"), sliceObject())}'
  else echo '${list(podObject("old", "ready"), sliceObject("old"))}'; fi ;;
delete) : > '${cut}'; ${ready} ;;
wait) ${waits[pod]} ;;
*) exit 9 ;;
esac
`;
}

/**
 * This function starts a route. The relay sends each connection of the port of the proxy to the port of the
 * peer. After the cut, the relay keeps each connection from before the cut and sends nothing on it. This is the bad order
 * of the two events: the pod is gone, and the close of its connections did not arrive. A connection from before the ready
 * state of the new pod opens and gets no answer. Each connection from after that state operates.
 */
export async function startTestRoute(options: TestRouteOptions = {}): Promise<TestRoute> {
  const folder = mkdtempSync(join(tmpdir(), "rig-test-route-"));
  const cut = join(folder, "cut");
  const kubectl = join(folder, "kubectl");
  writeFileSync(kubectl, kubectlProgram(cut, options.pod ?? "ends", options.newPodAfterS ?? 0), { mode: 0o755 });

  const pairs = Array.from({ length: options.pairs ?? 1 }, (_one, at) => at);
  const placeholders = pairs.map(() => createServer());
  const peerPort = await listenInRow(placeholders);
  const ends = new Set<Socket>();
  /** This function sends one connection of the pair `pair` to its peer. */
  const relayOne = (client: Socket, pair: number): void => {
    const beforeCut = !existsSync(cut);
    if (!beforeCut && !existsSync(`${cut}.new`)) {
      ends.add(client);
      client.on("error", () => undefined);
      return;
    }
    const peer = connect({ host: "127.0.0.1", port: peerPort + pair, allowHalfOpen: true });
    for (const [from, to] of [[client, peer], [peer, client]] as const) {
      ends.add(from);
      /** This function tells if the pod of this connection is gone. */
      const gone = (): boolean => beforeCut && existsSync(cut);
      from.on("data", (bytes) => {
        if (!gone()) to.write(bytes);
      });
      from.on("end", () => {
        if (!gone()) to.end();
      });
      from.on("error", () => undefined);
      from.on("close", () => {
        ends.delete(from);
        if (!gone()) to.destroy();
      });
    }
  };
  const relays = pairs.map((pair) => createServer({ allowHalfOpen: true }, (client) => relayOne(client, pair)));
  const proxyPort = await listenInRow(relays);
  await Promise.all(placeholders.map(stop));
  const last = pairs.length - 1;
  return {
    env: {
      RIG_PROXY_PORTS: `${String(proxyPort)}-${String(proxyPort + last)}`,
      RIG_PEER_PORTS: `${String(peerPort)}-${String(peerPort + last)}`,
      RIG_PROXY_RECORDS: folder,
      RIG_RUNG: "kind",
      RIG_KIND_KUBECTL: kubectl,
      RIG_KIND_KUBECONFIG: join(folder, "kubeconfig"),
    },
    proxyPort,
    peerPort,
    close: async () => {
      for (const socket of ends) socket.destroy();
      await Promise.all(relays.map(stop));
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
