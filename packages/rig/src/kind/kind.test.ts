import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { planOf } from "@mark1russell7/harness";
import { describe, expect, it } from "vitest";
import { portPairs } from "../container/ports.ts";
import { closureOf, PROXY_BASE, PROXY_FILES, PROXY_IMAGE, PROXY_IMPORTS, PROXY_VENDOR, stageContext } from "./context.ts";
import { POD_RECORDS, PROXY_APP, probePair, proxyObjects } from "./objects.ts";
import { kindRouteOf, untilServed } from "./route.ts";

/** The folder of the rig package. */
const rig = fileURLToPath(new URL("../..", import.meta.url));

const pairs = portPairs("RIG_PROXY_PORTS", "30200-30203", "RIG_PEER_PORTS", "9600-9603");

/** The parts of the objects that the tests read. */
interface Objects {
  readonly spec: {
    readonly template: {
      readonly spec: {
        readonly shareProcessNamespace: boolean;
        readonly containers: readonly {
          readonly imagePullPolicy: string;
          readonly env: readonly { readonly name: string; readonly value: string }[];
          readonly readinessProbe: { readonly tcpSocket: { readonly port: number } };
        }[];
      };
    };
  };
}
interface Service {
  readonly spec: { readonly type: string; readonly ports: readonly { readonly port: number; readonly targetPort: number; readonly nodePort: number }[] };
}

describe("the objects of the fault proxy at the rung kind", () => {
  const [deployment, service] = proxyObjects({ image: "wirelab-rig-proxy:0123456789ab", peerHost: "172.18.0.1", pairs }) as [Objects, Service];
  const container = deployment.spec.template.spec.containers[0];
  const env = Object.fromEntries((container?.env ?? []).map((one) => [one.name, one.value]));

  it("give each proxy port of the route as its node port, and no other port", () => {
    expect(service.spec.type).toBe("NodePort");
    expect(service.spec.ports.map((one) => [one.port, one.targetPort, one.nodePort])).toEqual(pairs.map((one) => [one.proxy, one.proxy, one.proxy]));
  });

  it("start the proxy on the pairs of the route and on the pair of the readiness probe", () => {
    expect(probePair(pairs)).toEqual({ proxy: 30204, peer: 9604 });
    expect(env).toEqual({ PEER_HOST: "172.18.0.1", PEER_PORTS: "9600-9604", PROXY_PORTS: "30200-30204", RECORDS: POD_RECORDS });
    expect(container?.readinessProbe.tcpSocket.port).toBe(30204);
  });

  it("use the loaded image, and stop the process at the signal TERM", () => {
    expect(container?.imagePullPolicy).toBe("Never");
    expect(deployment.spec.template.spec.shareProcessNamespace).toBe(true);
  });

  it("refuse a route with no pair or with ports that are not consecutive", () => {
    expect(() => proxyObjects({ image: PROXY_APP, peerHost: "h", pairs: [] })).toThrow(/no pair/);
    expect(() => proxyObjects({ image: PROXY_APP, peerHost: "h", pairs: [pairs[0] ?? { proxy: 1, peer: 2 }, { proxy: 30210, peer: 9601 }] })).toThrow(/not consecutive/);
  });
});

describe("the kind route", () => {
  it("is undefined at the other rungs", () => {
    expect(kindRouteOf({ RIG_PROXY_PORTS: "30200-30203" })).toBeUndefined();
  });

  it("needs kubectl and the kubeconfig at the rung kind", () => {
    expect(() => kindRouteOf({ RIG_RUNG: "kind", RIG_KIND_KUBECTL: "/k" })).toThrow(/RIG_KIND_KUBECONFIG/);
    expect(kindRouteOf({ RIG_RUNG: "kind", RIG_KIND_KUBECTL: "/k", RIG_KIND_KUBECONFIG: "/c" })).toEqual({ kubectl: "/k", kubeconfig: "/c" });
  });
});

/** This function starts a TCP server on `port` of the loopback address. Port 0 gives a free port. */
async function listen(port: number): Promise<Server> {
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server;
}

const stop = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

describe("the wait for a served node port", () => {
  it("ends when the port starts to accept after some refusals", async () => {
    const free = await listen(0);
    const { port } = free.address() as AddressInfo;
    await stop(free);
    let late: Server | undefined;
    const timer = setTimeout(() => void listen(port).then((server) => (late = server)), 500);
    try {
      await untilServed("127.0.0.1", port, 10_000);
      expect(late).toBeDefined();
    } finally {
      clearTimeout(timer);
      if (late !== undefined) await stop(late);
    }
  });

  it("throws when the limit passes before the port accepts", async () => {
    const free = await listen(0);
    const { port } = free.address() as AddressInfo;
    await stop(free);
    await expect(untilServed("127.0.0.1", port, 300)).rejects.toThrow(`The route did not serve 127.0.0.1:${String(port)} in 300 ms.`);
  });
});

describe("the build context of the image of the proxy", () => {
  it("holds one version of each package that the proxy needs", () => {
    const closure = closureOf(PROXY_IMPORTS, rig);
    const names = closure.map((one) => one.name);
    expect(names.slice(0, 2)).toEqual([...PROXY_IMPORTS]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("is a build that the harness accepts, on the pinned base", () => {
    const folder = mkdtempSync(join(tmpdir(), "rig-kind-context-"));
    try {
      const source = stageContext(join(folder, "context"), rig, join(rig, "..", "..", "pnpm-lock.yaml"));
      const plan = planOf(source) as { readonly kind: string; readonly tag: string; readonly files: readonly { readonly at: string }[] };
      expect(plan.kind).toBe("build");
      expect(plan.tag).toMatch(new RegExp(`^${PROXY_IMAGE}:[0-9a-f]{12}$`));
      const files = plan.files.map((one) => one.at);
      for (const file of [...PROXY_FILES, "package.json", "pnpm-lock.yaml"]) expect(files).toContain(file);
      // The harness leaves each folder node_modules out of a context, so each package of the proxy is in the folder vendor.
      for (const one of closureOf(PROXY_IMPORTS, rig)) expect(files).toContain(`${PROXY_VENDOR}/${one.name}/package.json`);
      expect(files.filter((file) => file.split("/").includes("node_modules"))).toEqual([]);
      expect(readFileSync(join(folder, "context", "Dockerfile"), "utf8").split("\n")[0]).toBe(`FROM ${PROXY_BASE}`);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
