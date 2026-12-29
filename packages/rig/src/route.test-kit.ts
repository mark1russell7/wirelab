/**
 * A route with a fault proxy in the test process, for the unit tests of the route. A relay is in the place of the proxy,
 * and a small program is in the place of kubectl. Thus a test sets the order of the end of a pod and the close of its
 * connections, with no container and no cluster.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A route in the test process. */
export interface TestRoute {
  /** The variables of the route, as the workflow sets them. */
  readonly env: Readonly<Record<string, string>>;
  readonly proxyPort: number;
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
}

/** This function starts `server` on a free port and gives the port. */
async function listenOnFree(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/**
 * This function gives the text of a program with the commands `get`, `delete` and `wait` of kubectl. The program makes
 * the file `cut` at the first `delete`. Then the pod `old` is gone and the pod `new` serves.
 */
function kubectlProgram(cut: string, pod: PodEnd): string {
  const list = (name: string): string => JSON.stringify({ items: [{ metadata: { name }, status: { conditions: [{ type: "Ready", status: "True" }] } }] });
  const waits: Readonly<Record<PodEnd, string>> = {
    ends: "exit 0",
    "ends late": "sleep 2.5",
    stays: "echo 'error: timed out waiting for the condition on pods/old' >&2; exit 1",
  };
  return `#!/bin/sh
case "$3" in
get) if [ -e '${cut}' ]; then echo '${list("new")}'; else echo '${list("old")}'; fi ;;
delete) : > '${cut}' ;;
wait) ${waits[pod]} ;;
*) exit 9 ;;
esac
`;
}

/**
 * This function starts a route with one pair. The relay sends each connection of the port of the proxy to the port of the
 * peer. After the cut, the relay keeps each connection from before the cut and sends nothing on it. This is the bad order
 * of the two events: the pod is gone, and the close of its connections did not arrive. Each new connection operates.
 */
export async function startTestRoute(options: TestRouteOptions = {}): Promise<TestRoute> {
  const folder = mkdtempSync(join(tmpdir(), "rig-test-route-"));
  const cut = join(folder, "cut");
  const kubectl = join(folder, "kubectl");
  writeFileSync(kubectl, kubectlProgram(cut, options.pod ?? "ends"), { mode: 0o755 });

  const placeholder = createServer();
  const peerPort = await listenOnFree(placeholder);
  const ends = new Set<Socket>();
  const relay = createServer({ allowHalfOpen: true }, (client) => {
    const beforeCut = !existsSync(cut);
    const peer = connect({ host: "127.0.0.1", port: peerPort, allowHalfOpen: true });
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
  });
  const proxyPort = await listenOnFree(relay);
  await new Promise<void>((resolve) => placeholder.close(() => resolve()));
  return {
    env: {
      RIG_PROXY_PORTS: `${String(proxyPort)}-${String(proxyPort)}`,
      RIG_PEER_PORTS: `${String(peerPort)}-${String(peerPort)}`,
      RIG_PROXY_RECORDS: folder,
      RIG_RUNG: "kind",
      RIG_KIND_KUBECTL: kubectl,
      RIG_KIND_KUBECONFIG: join(folder, "kubeconfig"),
    },
    proxyPort,
    peerPort,
    close: async () => {
      for (const socket of ends) socket.destroy();
      await new Promise<void>((resolve) => relay.close(() => resolve()));
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
