/**
 * The start of the fault proxy of the rung `container`. This script starts `fault-proxy.ts` in a container of the stock
 * image node 24.21.0 on Alpine, at the digest of the Node lab of `@mark1russell7/harness`. The container mounts the
 * workspace with no write access. It reaches the scripted peer of the test process through the gateway of Docker. The
 * client in the test process connects to the published ports of the container.
 *
 * The container publishes each port of `RIG_PROXY_PORTS` on the loopback address of the host. The proxy on each port
 * connects to the port of `RIG_PEER_PORTS` at the same place of the range.
 *
 * The workflows `rig.yml` and `rig-arms.yml` start this script. It needs `RIG_PEER_PORTS`, `RIG_PROXY_PORTS`, `RIG_PROXY_RECORDS` and
 * `GITHUB_WORKSPACE`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { portPairs } from "./ports.ts";

/** The image of the container, at the digest of the Node lab of `@mark1russell7/harness`. */
const IMAGE = "node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1";

/** The name of the container. The workflows read its log with this name. */
const NAME = "rig-proxy";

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

/** This function gives the log of the container, with the error stream. */
function logOf(): string {
  try {
    return execFileSync("docker", ["logs", NAME], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    return String(error);
  }
}

const range = required("RIG_PROXY_PORTS");
const peerRange = required("RIG_PEER_PORTS");
const pairs = portPairs("RIG_PROXY_PORTS", range, "RIG_PEER_PORTS", peerRange);
const records = required("RIG_PROXY_RECORDS");
const workspace = required("GITHUB_WORKSPACE");

mkdirSync(records, { recursive: true });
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
  "RECORDS=/records",
  IMAGE,
  "node",
  "src/container/fault-proxy.ts",
]);

for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
  if (logOf().split("\n").includes("ready")) {
    process.stdout.write(`The fault proxy listens on ${String(pairs.length)} ports after ${String(attempt)} attempts.\n`);
    process.exit(0);
  }
  if (docker(["inspect", "--format", "{{.State.Running}}", NAME]).trim() !== "true") {
    process.stderr.write(`The fault proxy stopped.\n${logOf()}`);
    process.exit(1);
  }
  await sleep(1_000);
}
process.stderr.write(`The fault proxy does not listen after ${String(ATTEMPTS)} s.\n${logOf()}`);
process.exit(1);
