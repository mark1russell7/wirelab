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
import { writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DAEMONS,
  FABRIC_CLIENT,
  FABRIC_DEVICE,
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
import { CONTROL_PORT, devicesOf, laneRoutes, type Lane } from "./lanes.ts";
import { hostDocker as docker, rungNodes } from "./nodes.ts";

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

/** The two leaves, each with the network behind the other leaf. */
const LEAVES = ROUTERS.flatMap((router) => (router.remote === undefined ? [] : [{ name: router.name, remote: router.remote }]));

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
async function writeLab(near: string, far: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "rig-fabric-"));
  writeFileSync(join(dir, "daemons"), DAEMONS);
  for (const router of ROUTERS) writeFileSync(join(dir, `${router.name}.conf`), frrConf(router, FABRIC_TIER_BFD_TIMERS));
  const file = join(dir, "lab.clab.yml");
  writeFileSync(file, topologyOf(LAB, dir, near, far, FABRIC_TIER_BFD_TIMERS));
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
    const nodes = rungNodes("fabric", workspace);
    let lab: { readonly tool: string; readonly file: string } | undefined;
    const close = async (): Promise<void> => {
      await nodes.writeLogs(folder, ROUTERS.map((router) => routerOf(router.name)));
      if (lab !== undefined) await host("sudo", [lab.tool, "destroy", "--topo", lab.file, "--cleanup"]).catch(errorMessage);
      await nodes.remove();
    };
    try {
      const tool = await ensureTool(CONTAINERLAB as unknown as Parameters<typeof ensureTool>[0]);
      await nodes.startEnds([], []);
      const near = await bridgeOf(nodes.near);
      const far = await bridgeOf(nodes.far);
      lab = { tool, file: await writeLab(nodes.near, nodes.far) };
      await host("sudo", [tool, "deploy", "--topo", lab.file]);
      await addressEnd(nodes.near, FABRIC_CLIENT, "10.1.0.1", "10.2.0.0/24");
      await addressEnd(nodes.far, FABRIC_TARGET, "10.2.0.1", "10.1.0.0/24");
      const lanes = laneRoutes({ proxyHost: near.address, control: `http://${far.address}:${String(CONTROL_PORT)}`, peerHost: FABRIC_TARGET, folder });
      await nodes.startLanes(lanes, FABRIC_TARGET, far.gateway);
      await nodes.untilListening();
      await nodes.untilReady("converged route", fabricLacks);
      await holdPath(nodes.near, FABRIC_TARGET);
      await holdPath(nodes.far, FABRIC_CLIENT);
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
