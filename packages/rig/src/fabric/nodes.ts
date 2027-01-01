/**
 * The containers of a rung with two ends: `fabric` and `vm`. The near end has the fault proxies of the lanes. The far end
 * has the peers with a script, and a relay for the peers of the test process. The two rungs have the same programs at
 * the two ends. Only the network between the ends is different.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FABRIC_STREAM_IMAGE, host } from "@mark1russell7/harness";
import { errorMessage } from "@mark1russell7/text";
import { controlOf, PEER_CLI } from "../container/peer-container.ts";
import type { ArmsRung } from "./arms.ts";
import { allLanes, CONTROL_PORT, FIRST_PORTS, proxyEnvOf, type Lane } from "./lanes.ts";

/** This type is a function that starts `docker` with its arguments and gives the output. A test gives its own function. */
export type Docker = (...args: string[]) => Promise<string>;

/** The `docker` of this machine. */
export const hostDocker: Docker = (...args) => host("docker", args);

/** This type is a function that gives the log of a container: its two output streams. A test gives its own function. */
export type DockerLog = (name: string) => Promise<string>;

/** The log of a container on the Docker of this machine. */
export const hostDockerLog: DockerLog = (name) => host("sh", ["-c", 'docker logs "$1" 2>&1', "sh", name]);

/** The wait for a state of the start, in ms. A wait that passes its limit stops the start with the state that it lacks. */
const READY = { limitMs: 90_000, everyMs: 500 };

/** The containers of one open rung. */
export interface RungNodes {
  /** The names of the containers of the two ends. */
  readonly near: string;
  readonly far: string;
  /** This function starts the two ends. The options of `docker run` put each end in its network. */
  startEnds(nearOptions: readonly string[], farOptions: readonly string[]): Promise<void>;
  /** This function starts the relay at the far end, and one fault proxy for each lane at the near end. `relayHost` is the host of the test process. */
  startLanes(lanes: readonly Lane[], peerHost: string, relayHost: string): Promise<void>;
  /** This function waits until each program of the two ends listens. */
  untilListening(): Promise<void>;
  /** This function waits until `lacks` gives undefined. After the limit it throws with the last state that `lacks` gave. */
  untilReady(what: string, lacks: () => Promise<string | undefined>): Promise<void>;
  /** This function writes the log of each container to `folder`. The names `more` are containers of the network. */
  writeLogs(folder: string, more?: readonly string[]): Promise<void>;
  /** This function removes the containers. */
  remove(): Promise<void>;
}

/** This function gives the environment `env` as options of `docker run`. */
const envOptions = (env: Readonly<Record<string, string>>): string[] => Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]);

/** This function gives the containers of the rung `rung`. `workspace` is the folder of the repository. Each container reads it with no write access. */
export function rungNodes(rung: ArmsRung, workspace: string, docker: Docker = hostDocker, logOf: DockerLog = hostDockerLog): RungNodes {
  const nameOf = (part: string): string => `rig-${rung}-${part}`;
  const [near, far, relay] = [nameOf("near"), nameOf("far"), nameOf("relay")];
  const proxies: string[] = [];
  const all = (): string[] => [near, far, relay, ...proxies];

  const start = (name: string, options: readonly string[], command: readonly string[]): Promise<string> =>
    docker("run", "--detach", "--init", "--name", name, "--volume", `${workspace}:/work:ro`, "--workdir", "/work/packages/rig", ...options, FABRIC_STREAM_IMAGE, ...command);

  const untilReady: RungNodes["untilReady"] = async (what, lacks) => {
    const end = Date.now() + READY.limitMs;
    for (;;) {
      const lack = await lacks().catch(errorMessage);
      if (lack === undefined) return;
      if (Date.now() >= end) throw new Error(`The rung ${rung} has no ${what} after ${String(READY.limitMs)} ms: ${lack}`);
      await sleep(READY.everyMs);
    }
  };

  /** This function waits until the log of the container `name` has a line for which `starts` gives true. */
  const untilStarted = (name: string, starts: (line: string) => boolean): Promise<void> =>
    untilReady(`start of ${name}`, async () => {
      const log = await docker("logs", name);
      if (log.split("\n").some(starts)) return undefined;
      return `its log is "${log.trim().slice(-500)}"`;
    });

  return {
    near,
    far,
    untilReady,
    async startEnds(nearOptions, farOptions) {
      await start(near, nearOptions, ["sleep", "infinity"]);
      await start(far, farOptions, ["node", PEER_CLI, "--host", "0.0.0.0", "--port", String(CONTROL_PORT)]);
    },
    async startLanes(lanes, peerHost, relayHost) {
      await start(relay, ["--network", `container:${far}`, ...envOptions({ RELAY_HOST: relayHost, RELAY_PORTS: allLanes(FIRST_PORTS.peer) })], ["node", "src/fabric/relay.ts"]);
      for (const [at, lane] of lanes.entries()) {
        const name = nameOf(`proxy-${String(at + 1)}`);
        // The container writes to the folder, and the test process adds its leases to the same folder.
        mkdirSync(lane.RIG_PROXY_RECORDS, { recursive: true });
        proxies.push(name);
        await start(name, ["--network", `container:${near}`, "--volume", `${lane.RIG_PROXY_RECORDS}:/records`, ...envOptions(proxyEnvOf(lane, peerHost, "/records"))], ["node", "src/container/fault-proxy.ts"]);
      }
    },
    async untilListening() {
      await untilStarted(far, (line) => controlOf(line) !== undefined);
      for (const name of [relay, ...proxies]) await untilStarted(name, (line) => line === "ready");
    },
    async writeLogs(folder, more = []) {
      mkdirSync(folder, { recursive: true });
      // A container that did not start has no log. The other logs stay useful then.
      for (const name of [...all(), ...more]) writeFileSync(join(folder, `${name}.log`), await logOf(name).catch(errorMessage));
    },
    async remove() {
      await docker("rm", "--force", "--volumes", ...all()).catch(errorMessage);
    },
  };
}
