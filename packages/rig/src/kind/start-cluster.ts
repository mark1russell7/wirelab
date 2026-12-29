/**
 * The start of the rung `kind`. This script makes a kind cluster with `@mark1russell7/kind`. The cluster has one control
 * plane, one worker, kube-proxy in the mode iptables and the CNI kindnet. The script builds the image of the fault proxy
 * with `@mark1russell7/harness`, and copies it into each node. Then it starts the proxy as a Deployment behind a Service
 * of type NodePort (`objects.ts`).
 *
 * The peers with a script operate in a pod of their own, from the same image. The proxy reaches them at the address of
 * their Service.
 *
 * The pod reaches the other peers of the test process at the gateway of the Docker network of the cluster. The client
 * in the test process connects to the address of the worker at the node port of each pair.
 *
 * The job `kind` of the workflow `rig.yml` starts this script. It needs `RIG_PEER_PORTS`, `RIG_PROXY_PORTS`,
 * `RIG_KIND_DIR` and `GITHUB_ENV`. It adds `RIG_PROXY_HOST`, `RIG_KIND_KUBECTL` and `RIG_KIND_KUBECONFIG` to the
 * file `GITHUB_ENV`, for the next steps. It also adds the route to the peers with a script.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { imageOf } from "@mark1russell7/harness";
import { createCluster, ensureTool, KUBECTL, scenario } from "@mark1russell7/kind";
import { scriptEnvOf } from "../container/peer-container.ts";
import { portPairs } from "../container/ports.ts";
import { stageContext } from "./context.ts";
import { PEER_APP, peerObjects, PROXY_APP, PROXY_SELECTOR, proxyObjects } from "./objects.ts";
import { untilServed } from "./route.ts";

/** The name of the cluster. Its Docker network is `systems-wirelab-rig`. */
const CLUSTER = "wirelab-rig";

/** The node ports of the proxy for the peers with a script. */
const SCRIPT_PROXY_PORTS = "30300-30427";

/** The ports of the Service of the peers with a script, in the order of the ports of the proxy. */
const SCRIPT_PEER_PORTS = "10600-10727";

/** The node port of the control server of the peers. */
const CONTROL_NODE_PORT = 30_199;

/** This function gives the value of the environment variable `name`, or throws an error when it has no value. */
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`The start of the rung kind needs the environment variable ${name}.`);
  return value;
}

/** This function gives the IPv4 gateway of the Docker network `network`. */
function gatewayOf(network: string): string {
  const text = execFileSync("docker", ["network", "inspect", network, "--format", "{{range .IPAM.Config}}{{.Gateway}} {{end}}"], { encoding: "utf8" });
  const gateway = text.split(" ").find((one) => /^\d+\.\d+\.\d+\.\d+$/.test(one));
  if (gateway === undefined) throw new Error(`The Docker network ${network} has no IPv4 gateway: "${text.trim()}".`);
  return gateway;
}

const scriptPairs = portPairs("SCRIPT_PROXY_PORTS", SCRIPT_PROXY_PORTS, "SCRIPT_PEER_PORTS", SCRIPT_PEER_PORTS);
const pairs = portPairs("RIG_PROXY_PORTS", required("RIG_PROXY_PORTS"), "RIG_PEER_PORTS", required("RIG_PEER_PORTS"));
const dir = required("RIG_KIND_DIR");
const githubEnv = required("GITHUB_ENV");
const rig = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

mkdirSync(dir, { recursive: true });
const cluster = await createCluster(scenario(CLUSTER, "iptables", 1), join(dir, "cluster"));
const image = await imageOf(stageContext(join(dir, "context"), rig, join(rig, "..", "..", "pnpm-lock.yaml")));
await cluster.load(image);
const peerHost = gatewayOf(cluster.network);
// The next steps of the job read the state of the cluster with these values, also after a failed start.
appendFileSync(githubEnv, `RIG_KIND_KUBECTL=${await ensureTool(KUBECTL)}\nRIG_KIND_KUBECONFIG=${cluster.kubeconfig}\n`);

/** This function waits until the Deployment `app` serves. When it does not, the log gets the state of its pods. */
async function untilRolledOut(app: string, selector: string): Promise<void> {
  try {
    await cluster.kubectl(["rollout", "status", `deployment/${app}`, "--timeout=180s"]);
  } catch (error) {
    for (const args of [["describe", "pods", "--selector", selector], ["logs", "--selector", selector, "--tail=50"], ["get", "events"]]) {
      process.stderr.write(`$ kubectl ${args.join(" ")}\n${await cluster.kubectl(args).catch((failed: unknown) => String(failed))}\n`);
    }
    throw error;
  }
}

await cluster.apply(peerObjects({ image, peers: scriptPairs.map((one) => one.peer), controlNodePort: CONTROL_NODE_PORT }));
await untilRolledOut(PEER_APP, `app=${PEER_APP}`);
// The proxy gets the address of the Service, and not its name. Thus no case waits for the DNS of the cluster.
const scriptHost = (await cluster.kubectl(["get", "service", PEER_APP, "--output", "jsonpath={.spec.clusterIP}"])).trim();
if (!/^\d+\.\d+\.\d+\.\d+$/.test(scriptHost)) throw new Error(`The Service ${PEER_APP} has no IPv4 address: "${scriptHost}".`);
await cluster.apply(proxyObjects({ image, peerHost, pairs, scripts: { peerHost: scriptHost, pairs: scriptPairs } }));
await untilRolledOut(PROXY_APP, PROXY_SELECTOR);
const worker = (await cluster.kubectl(["get", "nodes", "--selector", "!node-role.kubernetes.io/control-plane", "--output", "jsonpath={.items[0].status.addresses[?(@.type==\"InternalIP\")].address}"])).trim();
if (worker === "") throw new Error("The cluster has no worker with an InternalIP.");
// A ready pod is not a served node port: kube-proxy adds its rules some time later. The first case of the first arm
// has no cut before it, so it does not wait for the route. Thus the start ends only when the first node port serves.
const first = pairs[0];
if (first === undefined) throw new Error("The route has no pair of ports.");
await untilServed(worker, first.proxy, 60_000);
await untilServed(worker, CONTROL_NODE_PORT, 60_000);
writeFileSync(join(dir, "manifest.json"), `${JSON.stringify({ image, peerHost, scriptHost, worker, manifest: await cluster.manifest() }, null, 2)}\n`);
appendFileSync(githubEnv, `RIG_PROXY_HOST=${worker}\n`);
appendFileSync(githubEnv, scriptEnvOf({ control: `http://${worker}:${String(CONTROL_NODE_PORT)}`, proxyPorts: SCRIPT_PROXY_PORTS, peerPorts: SCRIPT_PEER_PORTS, peerHost: scriptHost }));
process.stdout.write(`The fault proxy serves ${String(pairs.length)} node ports on ${worker}. It reaches the peers of the tests at ${peerHost}, and the peers with a script at ${scriptHost}.\n`);
