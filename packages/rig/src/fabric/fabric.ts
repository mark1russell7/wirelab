/**
 * The start of the rung `fabric`. The client and the peers are at the two ends of a leaf and spine fabric. The
 * fabric has four FRR routers under containerlab, with eBGP and BFD. The topology, the configuration of the routers and the readiness
 * rule are the ones of the layer E3 of `@mark1russell7/harness`.
 *
 * - The near container has the address 10.1.0.2 behind leaf1. The fault proxies of the lanes operate in its network.
 *   The client in the test process connects to them at the address of the container on the bridge of Docker.
 * - The far container has the address 10.2.0.2 behind leaf2. The peers with a script operate in it. A relay in its
 *   network brings the bytes of the other peers from the test process.
 *
 * Thus each byte of a reply goes from leaf2 across a spine to leaf1, before the proxy splits and delays it.
 *
 * The start needs Docker and `sudo`, so it operates in CI only. containerlab is a pinned release with a pinned hash.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  DAEMONS,
  FABRIC_CLIENT,
  FABRIC_DEVICE,
  FABRIC_STREAM_IMAGE,
  FABRIC_TARGET,
  FABRIC_TIER_BFD_TIMERS,
  frrConf,
  host,
  leafLacks,
  ROUTERS,
  topologyOf,
} from "@mark1russell7/harness";
import { ensureTool } from "@mark1russell7/kind";
import { errorMessage } from "@mark1russell7/text";
import { observeWork } from "../check-telemetry.ts";
import { controlOf, PEER_CLI } from "../container/peer-container.ts";
import { allLanes, CONTROL_PORT, devicesOf, FIRST_PORTS, laneRoutes, proxyEnvOf, type Lane } from "./lanes.ts";

/** The pinned release of containerlab. The hash is the digest of the asset in the release of `srl-labs/containerlab`. */
const CONTAINERLAB = {
  name: "containerlab",
  version: "0.82.0",
  assets: {
    "linux-x64": {
      url: "https://github.com/srl-labs/containerlab/releases/download/v0.82.0/containerlab_0.82.0_linux_amd64.tar.gz",
      sha256: "87a6415803848878c2c886bd79e89a4d0ee34091ebf889488ea1029cef7e2d78",
    },
  },
  entry: "containerlab",
} as const;

/** The name of the lab. containerlab names the container of a router `clab-<lab>-<router>`. */
const LAB = "rig-fabric";

/** The names of the containers of the two ends. */
const NEAR = "rig-fabric-near";
const FAR = "rig-fabric-far";
const RELAY = "rig-fabric-relay";

/** The two leaves, each with the network behind the other leaf. */
const LEAVES = ROUTERS.flatMap((router) => (router.remote === undefined ? [] : [{ name: router.name, remote: router.remote }]));

/** The wait for a state of the start, in ms. A wait that passes its limit stops the start with the state that it lacks. */
const READY = { limitMs: 90_000, everyMs: 500 };

/** The spine that carries the traffic while it operates. The leaves prefer it by its weight. */
const SPINE = "spine1";

/** The open rung. */
export interface RigFabric {
  readonly lanes: readonly Lane[];
  /** This function gives the route of each leaf to the network behind the other leaf, as the kernel of the leaf has it. */
  routes(): Promise<Record<string, string>>;
  /** This function gives the count of the bytes that leaf1 sent to the near end. */
  bytesToNear(): Promise<number>;
  /** This function drops each packet at the spine that carries the traffic, and gives nothing. The links stay up. */
  silenceSpine(): Promise<void>;
  /** This function writes the logs of the containers to the folder of the records, and removes the fabric. */
  close(): Promise<void>;
}

const docker = (...args: string[]): Promise<string> => host("docker", args);

/** This function waits until `lacks` gives undefined. After the limit it throws with the last state that `lacks` gave. */
async function untilReady(what: string, lacks: () => Promise<string | undefined>): Promise<void> {
  const end = Date.now() + READY.limitMs;
  for (;;) {
    const lack = await lacks().catch(errorMessage);
    if (lack === undefined) return;
    if (Date.now() >= end) throw new Error(`The rung fabric has no ${what} after ${String(READY.limitMs)} ms: ${lack}`);
    await sleep(READY.everyMs);
  }
}

/** This function waits until the log of the container `name` has a line for which `starts` gives true. */
function untilStarted(name: string, starts: (line: string) => boolean): Promise<void> {
  return untilReady(`start of ${name}`, async () => {
    const log = await docker("logs", name);
    if (log.split("\n").some(starts)) return undefined;
    return `its log is "${log.trim().slice(-500)}"`;
  });
}

/** This function starts a container `name` of the image of the rungs, with the workspace and no write access. */
function startNode(name: string, options: readonly string[], command: readonly string[], workspace: string): Promise<string> {
  return docker("run", "--detach", "--init", "--name", name, "--volume", `${workspace}:/work:ro`, "--workdir", "/work/packages/rig", ...options, FABRIC_STREAM_IMAGE, ...command);
}

/** This function gives the environment `env` as options of `docker run`. */
const envOptions = (env: Readonly<Record<string, string>>): string[] => Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]);

/** This function starts a program in the network of the container `name`, with the tools of the host. */
async function inNetworkOf(name: string, args: readonly string[]): Promise<string> {
  const pid = (await docker("inspect", "--format", "{{.State.Pid}}", name)).trim();
  return host("sudo", ["nsenter", "--target", pid, "--net", ...args]);
}

/** This function gives an end of the fabric its address, and its route to the other end through its leaf. */
async function addressEnd(name: string, address: string, leaf: string, remote: string): Promise<void> {
  await inNetworkOf(name, ["ip", "address", "add", `${address}/24`, "dev", FABRIC_DEVICE]);
  await inNetworkOf(name, ["ip", "link", "set", FABRIC_DEVICE, "up"]);
  await inNetworkOf(name, ["ip", "route", "replace", remote, "via", leaf, "dev", FABRIC_DEVICE]);
}

/**
 * This function throws when the path from the end `name` to `target` is not on the interface of the fabric. It reads the
 * path from the kernel of the end. Each end is also on the bridge of Docker. The records of a proxy have only the address of the target,
 * so they do not show such a path.
 */
async function holdPath(name: string, target: string): Promise<void> {
  const route = await inNetworkOf(name, ["ip", "-o", "route", "get", target]);
  if (devicesOf(route).join() !== FABRIC_DEVICE) throw new Error(`The path from ${name} to ${target} is not on the fabric: ${route.trim()}`);
}

const routerOf = (router: string): string => `clab-${LAB}-${router}`;

const vtysh = (leaf: string, view: string): Promise<string> => docker("exec", routerOf(leaf), "vtysh", "-c", view);

/** This function gives the route of the leaf to the network `remote`, as the kernel of the leaf has it. */
const routeOf = (leaf: { readonly name: string; readonly remote: string }): Promise<string> =>
  inNetworkOf(routerOf(leaf.name), ["ip", "-o", "route", "show", leaf.remote]);

/** This function gives what the leaves lack before the first byte of an arm, or undefined. The rule is `leafLacks` of the labs. */
async function fabricLacks(): Promise<string | undefined> {
  for (const leaf of LEAVES) {
    const lack = leafLacks({
      neighbors: await vtysh(leaf.name, "show bgp neighbors json"),
      route: `${await routeOf(leaf)} `,
      paths: await vtysh(leaf.name, `show bgp ipv4 unicast ${leaf.remote} json`),
      bfd: await vtysh(leaf.name, "show bfd peers json"),
    });
    if (lack !== null) return `${leaf.name}: ${lack}`;
  }
  return undefined;
}

/** This function writes the files of the lab to a new folder, and gives the path of the topology. */
async function writeLab(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "rig-fabric-"));
  writeFileSync(join(dir, "daemons"), DAEMONS);
  for (const router of ROUTERS) writeFileSync(join(dir, `${router.name}.conf`), frrConf(router, FABRIC_TIER_BFD_TIMERS));
  const file = join(dir, "lab.clab.yml");
  writeFileSync(file, topologyOf(LAB, dir, NEAR, FAR, FABRIC_TIER_BFD_TIMERS));
  return file;
}

/** This function gives a container its address on the bridge of Docker, and the address of the host on that bridge. */
async function bridgeOf(name: string): Promise<{ readonly address: string; readonly gateway: string }> {
  const [address = "", gateway = ""] = (await docker("inspect", "--format", "{{.NetworkSettings.Networks.bridge.IPAddress}} {{.NetworkSettings.Networks.bridge.Gateway}}", name)).trim().split(" ");
  if (address === "" || gateway === "") throw new Error(`The container ${name} has no address on the bridge of Docker.`);
  return { address, gateway };
}

/**
 * This function opens the rung. `workspace` is the folder of the repository, and `folder` gets the records of the lanes.
 * An error during the start writes the logs and removes the parts that the start made.
 */
export function openRigFabric(workspace: string, folder: string): Promise<RigFabric> {
  return observeWork("fabric-start", {}, async () => {
    const containers = [NEAR, FAR, RELAY];
    let lab: { readonly tool: string; readonly file: string } | undefined;
    const close = async (): Promise<void> => {
      mkdirSync(folder, { recursive: true });
      const names = [...containers, ...ROUTERS.map((router) => routerOf(router.name))];
      // A container that did not start has no log. The other logs stay useful then.
      for (const name of names) writeFileSync(join(folder, `${name}.log`), await host("sh", ["-c", 'docker logs "$1" 2>&1', "sh", name]).catch(errorMessage));
      if (lab !== undefined) await host("sudo", [lab.tool, "destroy", "--topo", lab.file, "--cleanup"]).catch(errorMessage);
      await docker("rm", "--force", "--volumes", ...containers).catch(errorMessage);
    };
    try {
      const tool = await ensureTool(CONTAINERLAB as unknown as Parameters<typeof ensureTool>[0]);
      await startNode(NEAR, [], ["sleep", "infinity"], workspace);
      await startNode(FAR, [], ["node", PEER_CLI, "--host", "0.0.0.0", "--port", String(CONTROL_PORT)], workspace);
      const near = await bridgeOf(NEAR);
      const far = await bridgeOf(FAR);
      lab = { tool, file: await writeLab() };
      await host("sudo", [tool, "deploy", "--topo", lab.file]);
      await addressEnd(NEAR, FABRIC_CLIENT, "10.1.0.1", "10.2.0.0/24");
      await addressEnd(FAR, FABRIC_TARGET, "10.2.0.1", "10.1.0.0/24");
      const lanes = laneRoutes({ proxyHost: near.address, control: `http://${far.address}:${String(CONTROL_PORT)}`, peerHost: FABRIC_TARGET, folder });
      await startNode(RELAY, ["--network", `container:${FAR}`, ...envOptions({ RELAY_HOST: far.gateway, RELAY_PORTS: allLanes(FIRST_PORTS.peer) })], ["node", "src/fabric/relay.ts"], workspace);
      for (const [at, lane] of lanes.entries()) {
        const name = `rig-fabric-proxy-${String(at + 1)}`;
        // The container writes to the folder, and the test process adds its leases to the same folder.
        mkdirSync(lane.RIG_PROXY_RECORDS, { recursive: true });
        containers.push(name);
        const options = ["--network", `container:${NEAR}`, "--volume", `${lane.RIG_PROXY_RECORDS}:/records`, ...envOptions(proxyEnvOf(lane, FABRIC_TARGET, "/records"))];
        await startNode(name, options, ["node", "src/container/fault-proxy.ts"], workspace);
      }
      await untilStarted(FAR, (line) => controlOf(line) !== undefined);
      for (const name of containers.slice(2)) await untilStarted(name, (line) => line === "ready");
      await untilReady("converged route", fabricLacks);
      await holdPath(NEAR, FABRIC_TARGET);
      await holdPath(FAR, FABRIC_CLIENT);
      return {
        lanes,
        routes: async () => Object.fromEntries(await Promise.all(LEAVES.map(async (leaf) => [leaf.name, (await routeOf(leaf)).trim()] as const))),
        // The interface eth3 of leaf1 is its link to the near end.
        bytesToNear: async () => Number(await docker("exec", routerOf("leaf1"), "cat", "/sys/class/net/eth3/statistics/tx_bytes")),
        silenceSpine: () =>
          observeWork("fabric-silence", { "rig.fabric.router": SPINE }, async () => {
            for (const chain of ["INPUT", "OUTPUT", "FORWARD"]) await inNetworkOf(routerOf(SPINE), ["iptables", "--insert", chain, "--jump", "DROP"]);
          }),
        close,
      };
    } catch (error) {
      await close();
      throw error;
    }
  });
}
