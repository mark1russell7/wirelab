import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { planOf } from "@mark1russell7/harness";
import { describe, expect, it } from "vitest";
import { portPairs } from "../container/ports.ts";
import { controlOf, PEER_CLI, scriptEnvOf } from "../container/peer-container.ts";
import { PROXY_BASE, PROXY_FILES, PROXY_IMAGE, PROXY_IMPORTS, stageContext } from "./context.ts";
import { PEER_CONTROL_PORT, peerObjects, POD_RECORDS, PROXY_APP, probePair, proxyObjects } from "./objects.ts";
import { kindRouteOf, podRecordCounts, podRecordText, servingPod, untilServed } from "./route.ts";

/** The folder of the rig package. */
const rig = fileURLToPath(new URL("../..", import.meta.url));

const pairs = portPairs("RIG_PROXY_PORTS", "30200-30203", "RIG_PEER_PORTS", "9600-9603");

const scripts = { peerHost: "10.96.0.7", pairs: portPairs("SCRIPT_PROXY_PORTS", "30300-30301", "SCRIPT_PEER_PORTS", "10600-10601") };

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
  const [deployment, service] = proxyObjects({ image: "wirelab-rig-proxy:0123456789ab", peerHost: "172.18.0.1", pairs, scripts }) as [Objects, Service];
  const container = deployment.spec.template.spec.containers[0];
  const env = Object.fromEntries((container?.env ?? []).map((one) => [one.name, one.value]));

  it("give each proxy port of the route as its node port, and no other port", () => {
    expect(service.spec.type).toBe("NodePort");
    expect(service.spec.ports.map((one) => [one.port, one.targetPort, one.nodePort])).toEqual([...pairs, ...scripts.pairs].map((one) => [one.proxy, one.proxy, one.proxy]));
  });

  it("start the proxy on the pairs of the route and on the pair of the readiness probe", () => {
    expect(probePair(pairs)).toEqual({ proxy: 30204, peer: 9604 });
    expect(env).toEqual({ PEER_HOST: "172.18.0.1", PEER_PORTS: "9600-9604", PROXY_PORTS: "30200-30204", SCRIPT_PEER_HOST: "10.96.0.7", SCRIPT_PEER_PORTS: "10600-10601", SCRIPT_PROXY_PORTS: "30300-30301", RECORDS: POD_RECORDS });
    expect(container?.readinessProbe.tcpSocket.port).toBe(30204);
  });

  it("use the loaded image, and stop the process at the signal TERM", () => {
    expect(container?.imagePullPolicy).toBe("Never");
    expect(deployment.spec.template.spec.shareProcessNamespace).toBe(true);
  });

  it("refuse a route with no pair or with ports that are not consecutive", () => {
    expect(() => proxyObjects({ image: PROXY_APP, peerHost: "h", pairs: [], scripts })).toThrow(/no pair/);
    expect(() => proxyObjects({ image: PROXY_APP, peerHost: "h", pairs: [pairs[0] ?? { proxy: 1, peer: 2 }, { proxy: 30210, peer: 9601 }], scripts })).toThrow(/not consecutive/);
  });
});

describe("the objects of the peers with a script at the rung kind", () => {
  const [deployment, peers, control] = peerObjects({ image: "wirelab-rig-proxy:0123456789ab", peers: [10_600, 10_601], controlNodePort: 30_199 }) as [
    { readonly spec: { readonly template: { readonly spec: { readonly containers: readonly { readonly command: readonly string[] }[] } } } },
    Service,
    Service,
  ];

  it("start the program of the peers of the test kit, which the image holds", () => {
    expect(deployment.spec.template.spec.containers.map((one) => one.command)).toEqual([["node", PEER_CLI, "--host", "0.0.0.0", "--port", String(PEER_CONTROL_PORT)]]);
    expect(existsSync(join(rig, PEER_CLI))).toBe(true);
  });

  it("give only the control server a node port, and each peer a port of the cluster", () => {
    expect([peers.spec.type, peers.spec.ports.map((one) => [one.port, one.targetPort, one.nodePort])]).toEqual(["ClusterIP", [[10_600, 10_600, undefined], [10_601, 10_601, undefined]]]);
    expect([control.spec.type, control.spec.ports.map((one) => [one.port, one.nodePort])]).toEqual(["NodePort", [[PEER_CONTROL_PORT, 30_199]]]);
  });
});

describe("the start of the peers with a script", () => {
  it("gives the port of the control server from its start line only", () => {
    expect(controlOf('{"control":"http://0.0.0.0:9190","port":9190}')).toBe(9190);
    expect(['{"control":"x"}', "{no JSON", "", "rigor-peer: a fault"].map(controlOf)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("gives each value that the route of the tests reads", () => {
    const lines = scriptEnvOf({ control: "http://c:1", proxyPorts: "1-2", peerPorts: "3-4", peerHost: "10.0.0.2" });
    expect(lines).toBe("RIG_SCRIPT_CONTROL=http://c:1\nRIG_SCRIPT_PROXY_PORTS=1-2\nRIG_SCRIPT_PEER_PORTS=3-4\nRIG_SCRIPT_PEER_HOST=10.0.0.2\n");
  });
});

describe.skipIf(process.platform === "win32")("the records in the pod of the proxy", () => {
  /** This function writes a program in place of kubectl. It has the pods `pods`, and `exec` starts the command here. */
  function kindWith(folder: string, pods: readonly { readonly name: string; readonly ready: string; readonly deleted?: boolean }[]) {
    const items = pods.map((one) => ({ kind: "Pod", metadata: { name: one.name, ...(one.deleted === true ? { deletionTimestamp: "now" } : {}) }, status: { conditions: [{ type: "Ready", status: one.ready }] } }));
    const file = join(folder, "kubectl");
    writeFileSync(
      file,
      `#!/bin/sh\nif [ "$3" = get ]; then echo '${JSON.stringify({ items })}'; exit 0; fi\n[ "$4" = pod/new ] || exit 9\nshift 7\nexec sh -c "$(printf %s "$1" | sed 's#${POD_RECORDS}/#${folder}/#g')"\n`,
      { mode: 0o755 },
    );
    return { kubectl: file, kubeconfig: "/c" };
  }

  it("come from the pod that serves, and a file that does not exist has no line", () => {
    const folder = mkdtempSync(join(tmpdir(), "rig-kind-records-"));
    try {
      const kind = kindWith(folder, [{ name: "old", ready: "True", deleted: true }, { name: "new", ready: "True" }]);
      writeFileSync(join(folder, "connections.jsonl"), '{"port":1}\n{"port":2}\n');
      expect(servingPod(kind)).toBe("pod/new");
      expect(podRecordCounts(kind, ["connections.jsonl", "faults.jsonl"])).toEqual([2, 0]);
      expect(podRecordText(kind, "connections.jsonl")).toBe('{"port":1}\n{"port":2}\n');
      expect(podRecordText(kind, "faults.jsonl")).toBe("");
      expect(() => servingPod(kindWith(folder, [{ name: "new", ready: "False" }]))).toThrow("The cluster has 0.");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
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
  it("is a build that the harness accepts on the pinned base, with its packages from the install of the workspace", () => {
    const folder = mkdtempSync(join(tmpdir(), "rig-kind-context-"));
    try {
      const context = join(folder, "context");
      const source = stageContext(context, rig);
      // The context has no copy of a package: the harness adds the packages.
      expect(readdirSync(context).sort()).toEqual([...PROXY_FILES, "Dockerfile", "package.json"].sort());
      const plan = planOf(source);
      if (plan.kind !== "build") throw new Error("The image of the proxy is not a build.");
      expect(plan.tag).toMatch(new RegExp(`^${PROXY_IMAGE}:[0-9a-f]{12}$`));
      expect(plan.record.bases).toEqual([PROXY_BASE]);
      expect(Object.keys(plan.record.locks)).toEqual(["pnpm-lock.yaml"]);
      expect(Object.keys(plan.record.versions)).toEqual(expect.arrayContaining([...PROXY_IMPORTS]));
      const files = plan.files.map((one) => one.at);
      for (const name of Object.keys(plan.record.versions)) expect(files).toContain(`node_modules/${name}/package.json`);
      // The pod of the peers starts this program from the image.
      expect(files).toContain(PEER_CLI);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("gives the files of the proxy each package that they need", () => {
    const folder = mkdtempSync(join(tmpdir(), "rig-kind-image-"));
    try {
      const plan = planOf(stageContext(join(folder, "context"), rig));
      if (plan.kind !== "build") throw new Error("The image of the proxy is not a build.");
      const image = join(folder, "image");
      for (const { file, at } of plan.files) {
        mkdirSync(dirname(join(image, at)), { recursive: true });
        copyFileSync(file, join(image, at));
      }
      // The folder is out of the workspace, so Node.js finds a package only in the files of the image.
      const program = `await Promise.all(${JSON.stringify(["./plan.ts", "./ports.ts", ...PROXY_IMPORTS])}.map((name) => import(name)));`;
      const run = spawnSync(process.execPath, ["--input-type=module", "--eval", program], { cwd: image, encoding: "utf8" });
      expect(run.status, run.stderr).toBe(0);
      // Node.js finds each import of a program before it runs the program. Thus the error of the proxy for its first
      // variable shows that each import of `fault-proxy.ts` is in the image.
      const proxy = spawnSync(process.execPath, [PROXY_FILES[0]], { cwd: image, encoding: "utf8", env: { ...process.env, PEER_HOST: "" } });
      expect(proxy.stderr).toContain("The fault proxy needs the environment variable PEER_HOST.");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
