/**
 * The lanes of the rung `fabric`. A lane is one complete route of the rung `container`: its own range of ports, its own
 * fault proxy and its own folder of records. The arms of a lane run one after the other, and the lanes run at the same
 * time. A probe reads the counts of the records before and after its calls. Thus these counts are of that probe only.
 *
 * A lane is a set of values for the environment variables of `src/peer-route.ts`. Each container arm reads its route
 * from them, so an arm needs no change for this rung. The rung has no copy of a probe.
 */

/** The count of the lanes. A hosted runner has four processors. */
export const LANE_COUNT = 4;

/** The count of the ports of a lane in each range. No process of an arm takes more than 85 pairs. */
export const LANE_PORTS = 128;

/** The first port of each range. Each lane takes the next `LANE_PORTS` ports of each range. */
export const FIRST_PORTS = { proxy: 11_000, peer: 12_000, scriptProxy: 13_000, scriptPeer: 14_000 } as const;

/** The port of the control server of the peers with a script. */
export const CONTROL_PORT = 9190;

/** The name of the environment variable that gives the lanes to the test processes, as JSON. */
export const LANES_VARIABLE = "RIG_FABRIC_LANES";

/** This function gives the range of the lane `lane` that starts at `first`, for example `11000-11127`. */
export function laneRange(first: number, lane: number): string {
  const start = first + lane * LANE_PORTS;
  return `${String(start)}-${String(start + LANE_PORTS - 1)}`;
}

/** This function gives the range of all lanes that starts at `first`. */
export function allLanes(first: number): string {
  return `${String(first)}-${String(first + LANE_COUNT * LANE_PORTS - 1)}`;
}

/** The addresses of the two ends of the route, as `laneRoutes` needs them. */
export interface LaneEnds {
  /** The host of the fault proxies, as the test process sees it. */
  readonly proxyHost: string;
  /** The URL of the control server of the peers with a script, as the test process sees it. */
  readonly control: string;
  /** The host of the peers, as the fault proxies see it. */
  readonly peerHost: string;
  /** The folder of the records. Each lane has its own folder in it. */
  readonly folder: string;
}

/** One lane: the values of the environment variables of its route. */
export interface Lane {
  readonly RIG_PROXY_PORTS: string;
  readonly RIG_PEER_PORTS: string;
  readonly RIG_PROXY_RECORDS: string;
  readonly RIG_PROXY_HOST: string;
  readonly RIG_SCRIPT_CONTROL: string;
  readonly RIG_SCRIPT_PROXY_PORTS: string;
  readonly RIG_SCRIPT_PEER_PORTS: string;
  readonly RIG_SCRIPT_PEER_HOST: string;
}

/** This function gives the folder of the records of the lane `lane` in the folder `folder`. */
export const laneFolder = (folder: string, lane: number): string => `${folder}/lane-${String(lane + 1)}`;

/** This function gives the lanes of the route between the two ends `ends`. */
export function laneRoutes(ends: LaneEnds): Lane[] {
  return Array.from({ length: LANE_COUNT }, (_, lane) => ({
    RIG_PROXY_PORTS: laneRange(FIRST_PORTS.proxy, lane),
    RIG_PEER_PORTS: laneRange(FIRST_PORTS.peer, lane),
    RIG_PROXY_RECORDS: laneFolder(ends.folder, lane),
    RIG_PROXY_HOST: ends.proxyHost,
    RIG_SCRIPT_CONTROL: ends.control,
    RIG_SCRIPT_PROXY_PORTS: laneRange(FIRST_PORTS.scriptProxy, lane),
    RIG_SCRIPT_PEER_PORTS: laneRange(FIRST_PORTS.scriptPeer, lane),
    RIG_SCRIPT_PEER_HOST: ends.peerHost,
  }));
}

/**
 * This function gives the environment of the fault proxy (`src/container/fault-proxy.ts`) of the lane `lane`. The proxy
 * reaches each peer of the lane at the host `peerHost`, and it writes its records to the folder `records`.
 */
export function proxyEnvOf(lane: Lane, peerHost: string, records: string): Record<string, string> {
  return {
    PEER_HOST: peerHost,
    PEER_PORTS: lane.RIG_PEER_PORTS,
    PROXY_PORTS: lane.RIG_PROXY_PORTS,
    SCRIPT_PEER_HOST: peerHost,
    SCRIPT_PEER_PORTS: lane.RIG_SCRIPT_PEER_PORTS,
    SCRIPT_PROXY_PORTS: lane.RIG_SCRIPT_PROXY_PORTS,
    RECORDS: records,
  };
}

/**
 * This function gives the lane of a test process from `env`. Vitest gives each live process a number from 1 to the count
 * of its workers in `VITEST_POOL_ID`. A number with no lane is an error, because two processes on one lane mix their records.
 */
export function laneOf(env: Readonly<Record<string, string | undefined>>): Lane {
  const lanes = JSON.parse(env[LANES_VARIABLE] ?? "[]") as readonly Lane[];
  const lane = lanes[Number(env["VITEST_POOL_ID"]) - 1];
  if (lane === undefined) throw new Error(`The test process ${env["VITEST_POOL_ID"] ?? "with no number"} has no lane. ${LANES_VARIABLE} has ${String(lanes.length)} lanes.`);
  return lane;
}

/**
 * This function gives the interfaces of the paths in `route`, the output of `ip route`. A route with one path on each of
 * two spines has two interfaces, so a check of one interface compares the whole list.
 */
export const devicesOf = (route: string): string[] => [...route.matchAll(/\bdev (\S+)/g)].map(([, device = ""]) => device);
