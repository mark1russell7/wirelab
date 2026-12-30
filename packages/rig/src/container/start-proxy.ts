/**
 * The start of the fault proxy of the rung `container`. This script starts `fault-proxy.ts` in a container of the stock
 * image node 24.21.0 on Alpine, at the digest of the Node lab of `@mark1russell7/harness`. The container mounts the
 * workspace with no write access. It reaches the peers of the test process through the gateway of Docker. The
 * client in the test process connects to the published ports of the container.
 *
 * The container publishes each port of `RIG_PROXY_PORTS` on the loopback address of the host. The proxy on each port
 * connects to the port of `RIG_PEER_PORTS` at the same place of the range.
 *
 * The script first starts the container of the peers. It has the same image and the same mount, and it operates the
 * control server of `@mark1russell7/rigor-testkit/http-peer`. A test gives a script to the control server, and the
 * peer of the script then listens in that container. The proxy connects to it through the bridge of Docker. The script
 * adds the route to these peers to the file `GITHUB_ENV`, for the next steps.
 *
 * The workflows `rig.yml` and `rig-arms.yml` start this script. It needs `RIG_PEER_PORTS`, `RIG_PROXY_PORTS`,
 * `RIG_PROXY_RECORDS`, `GITHUB_WORKSPACE` and `GITHUB_ENV`.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { controlOf, PEER_CLI, scriptEnvOf } from "./peer-container.ts";
import { portPairs } from "./ports.ts";

/** The image of the container, at the digest of the Node lab of `@mark1russell7/harness`. */
const IMAGE = "node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1";

/** The name of the container. The workflows read its log with this name. */
const NAME = "rig-proxy";

/** The name of the container of the peers. */
const PEER_NAME = "rig-peer";

/** The port of the control server in the container of the peers, and on the loopback address of the host. */
const CONTROL_PORT = 9190;

/** The ports of the proxy for the peers in their own container. */
const SCRIPT_PROXY_PORTS = "10200-10327";

/** The ports of the peers in their own container, in the order of the ports of the proxy. */
const SCRIPT_PEER_PORTS = "10600-10727";

/** The count of the checks of the log, one each second. */
const ATTEMPTS = 60;

/** This function gives the value of the environment variable `name`, or throws an error when it has no value. */
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`The start of the fault proxy needs the environment variable ${name}.`);
  return value;
}

/** This function starts `docker` with the arguments `args` and gives its output. */
function docker(args: readonly string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** This function gives the log of the container `name`, with the error stream. */
function logOf(name: string): string {
  try {
    return execFileSync("docker", ["logs", name], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    return String(error);
  }
}

/**
 * This function waits until the log of the container `name` has the line of its start: `starts` gives true for it. It
 * gives the count of the checks. It stops the script with the log when the container stops, or after `ATTEMPTS` checks.
 */
async function untilStarted(name: string, starts: (line: string) => boolean): Promise<number> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    if (logOf(name).split("\n").some(starts)) return attempt;
    if (docker(["inspect", "--format", "{{.State.Running}}", name]).trim() !== "true") {
      process.stderr.write(`The container ${name} stopped.\n${logOf(name)}`);
      process.exit(1);
    }
    await sleep(1_000);
  }
  process.stderr.write(`The container ${name} does not listen after ${String(ATTEMPTS)} s.\n${logOf(name)}`);
  process.exit(1);
}

const range = required("RIG_PROXY_PORTS");
const peerRange = required("RIG_PEER_PORTS");
const pairs = portPairs("RIG_PROXY_PORTS", range, "RIG_PEER_PORTS", peerRange);
const records = required("RIG_PROXY_RECORDS");
const workspace = required("GITHUB_WORKSPACE");
const githubEnv = required("GITHUB_ENV");

mkdirSync(records, { recursive: true });
docker([
  "run",
  "--detach",
  "--init",
  "--name",
  PEER_NAME,
  "--publish",
  `127.0.0.1:${String(CONTROL_PORT)}:${String(CONTROL_PORT)}`,
  "--volume",
  `${workspace}:/work:ro`,
  "--workdir",
  "/work/packages/rig",
  IMAGE,
  "node",
  PEER_CLI,
  "--host",
  "0.0.0.0",
  "--port",
  String(CONTROL_PORT),
]);
await untilStarted(PEER_NAME, (line) => controlOf(line) !== undefined);
const peerAddress = docker(["inspect", "--format", "{{.NetworkSettings.Networks.bridge.IPAddress}}", PEER_NAME]).trim();
if (!/^\d+\.\d+\.\d+\.\d+$/.test(peerAddress)) throw new Error(`The container ${PEER_NAME} has no IPv4 address on the bridge: "${peerAddress}".`);

docker([
  "run",
  "--detach",
  "--init",
  "--name",
  NAME,
  "--add-host",
  "host.docker.internal:host-gateway",
  "--publish",
  `127.0.0.1:${range}:${range}`,
  "--publish",
  `127.0.0.1:${SCRIPT_PROXY_PORTS}:${SCRIPT_PROXY_PORTS}`,
  "--volume",
  `${workspace}:/work:ro`,
  "--volume",
  `${records}:/records`,
  "--workdir",
  "/work/packages/rig",
  "--env",
  "PEER_HOST=host.docker.internal",
  "--env",
  `PEER_PORTS=${peerRange}`,
  "--env",
  `PROXY_PORTS=${range}`,
  "--env",
  `SCRIPT_PEER_HOST=${peerAddress}`,
  "--env",
  `SCRIPT_PEER_PORTS=${SCRIPT_PEER_PORTS}`,
  "--env",
  `SCRIPT_PROXY_PORTS=${SCRIPT_PROXY_PORTS}`,
  "--env",
  "RECORDS=/records",
  IMAGE,
  "node",
  "src/container/fault-proxy.ts",
]);

const attempts = await untilStarted(NAME, (line) => line === "ready");
appendFileSync(githubEnv, scriptEnvOf({ control: `http://127.0.0.1:${String(CONTROL_PORT)}`, proxyPorts: SCRIPT_PROXY_PORTS, peerPorts: SCRIPT_PEER_PORTS, peerHost: peerAddress }));
process.stdout.write(`The fault proxy listens on ${String(pairs.length)} ports after ${String(attempts)} attempts. The peers with a script are at ${peerAddress}.\n`);
