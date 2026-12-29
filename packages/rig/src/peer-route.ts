/**
 * The route between a client and its scripted peer. At the rung `process`, the client connects to the scripted server
 * in the test process. At the rung `container`, the client connects to a fault proxy in a Docker container, and the
 * proxy connects to the scripted server. Thus the bytes of each call go across a real container network.
 *
 * The workflow sets the route with environment variables. Without `RIG_PROXY_PORTS`, the route is the rung `process`.
 *
 * At the rung `container`, the route is a list of pairs of ports. A pair is one port of the proxy and one port of a
 * peer. The proxy on the first port connects only to the second port. Each peer takes a pair of its own from
 * `src/container/leases.ts`. Thus a request of the client of one peer has no way to a different peer. A request that
 * comes after the stop of its peer finds no listener, and the proxy ends its connection.
 *
 * This file is the one home of the route. `startPeer` starts a scripted server on it. A target with its own server takes
 * its listen address from `peerListen` and the address of its URLs from `peerAddress`.
 *
 * A peer whose script is data can operate in a container of its own. `RIG_SCRIPT_CONTROL` is the URL of a control server
 * of `@mark1russell7/rigor-testkit/http-peer` in that container. `startScriptPeer` then gives the script to it, and the
 * proxy connects to that container. Thus the client and the peer are the two ends of a real network.
 */
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { startScriptedServer, type ScriptedServer, type ScriptedServerOptions } from "@mark1russell7/rigor-testkit/http";
import { startRemotePeer, type PeerScript, type RemotePeer } from "@mark1russell7/rigor-testkit/http-peer";
import { observeWork } from "./check-telemetry.ts";
import { leasePair } from "./container/leases.ts";
import { portPairs, type PortPair } from "./container/ports.ts";
import { noteRouteEvent, watchPair } from "./route-events.ts";

/** The route of the rung `container`. */
export interface ContainerRoute {
  /** The host of the ports of the proxy, as the test process sees them. */
  readonly proxyHost: string;
  /** The pairs of the route. The proxy on the port `proxy` of a pair connects only to the port `peer` of that pair. */
  readonly pairs: readonly PortPair[];
  /** The folder where the proxy writes its records. The file of the leases of the pairs is in it too. */
  readonly records: string;
}

/** This function gives the value of the variable `name` of `env`. It throws when the route needs it and it has no value. */
function routeValue(env: Readonly<Record<string, string | undefined>>, name: string): string {
  const value = env[name];
  if (value === undefined || value === "") throw new Error(`RIG_PROXY_PORTS has a value, so ${name} needs a value too.`);
  return value;
}

/**
 * This function reads the route of the rung `container` from `env`. `RIG_PROXY_PORTS` is a range, for example `9200-9455`.
 * `RIG_PEER_PORTS` is the range of the ports of the peers, with the same count of ports. `RIG_PROXY_RECORDS` is the
 * folder of the records. The function gives undefined when `RIG_PROXY_PORTS` has no value.
 */
export function containerRouteOf(env: Readonly<Record<string, string | undefined>>): ContainerRoute | undefined {
  const ports = env["RIG_PROXY_PORTS"];
  if (ports === undefined || ports === "") return undefined;
  return {
    proxyHost: env["RIG_PROXY_HOST"] ?? "127.0.0.1",
    pairs: portPairs("RIG_PROXY_PORTS", ports, "RIG_PEER_PORTS", routeValue(env, "RIG_PEER_PORTS")),
    records: routeValue(env, "RIG_PROXY_RECORDS"),
  };
}

/** The route to the peers in a container of their own. */
export interface ScriptRoute {
  /** The URL of the control server of the peers, as the test process sees it. */
  readonly control: string;
  /** The host of the ports of the proxy, as the test process sees them. */
  readonly proxyHost: string;
  /** The pairs of the route. The port `peer` of a pair is a port of the container of the peers. */
  readonly pairs: readonly PortPair[];
  /** The folder of the file of the leases of these pairs. */
  readonly leases: string;
}

/**
 * This function reads the route to the peers in their own container from `env`. It gives undefined when
 * `RIG_SCRIPT_CONTROL` has no value. Then each peer operates in the test process. `RIG_SCRIPT_PROXY_PORTS` and
 * `RIG_SCRIPT_PEER_PORTS` are the two ranges of the pairs.
 */
export function scriptRouteOf(env: Readonly<Record<string, string | undefined>>): ScriptRoute | undefined {
  const control = env["RIG_SCRIPT_CONTROL"];
  if (control === undefined || control === "") return undefined;
  const route = containerRouteOf(env);
  if (route === undefined) throw new Error("RIG_SCRIPT_CONTROL has a value, so RIG_PROXY_PORTS needs a value too.");
  return {
    control,
    proxyHost: route.proxyHost,
    pairs: portPairs("RIG_SCRIPT_PROXY_PORTS", env["RIG_SCRIPT_PROXY_PORTS"] ?? "", "RIG_SCRIPT_PEER_PORTS", env["RIG_SCRIPT_PEER_PORTS"] ?? ""),
    leases: join(route.records, "scripts"),
  };
}

/** The rung of a run with a fault proxy: `kind` when the proxy operates in a pod, and `container` for a Docker container. */
export type WireRung = "container" | "kind";

/** This function gives the rung of the fault proxy of `env`. `RIG_RUNG` has the value `kind` for a proxy in a pod. */
export function wireRungOf(env: Readonly<Record<string, string | undefined>> = process.env): WireRung {
  return env["RIG_RUNG"] === "kind" ? "kind" : "container";
}

/** The address of a peer: a host and a port. */
export interface PeerAddress {
  readonly host: string;
  readonly port: number;
  /** The host and the port as one text, for example `127.0.0.1:9200`. A URL of the peer starts with it. */
  readonly authority: string;
}

/** The address where a peer listens. Each server of a target gives it to `listen` or to the options of its server. */
export interface PeerListen {
  readonly host: string;
  readonly port: number;
}

/**
 * This function gives the address where a new peer listens on the route of `env`. At the rung `process`, it is a free
 * port of the loopback address. At the rung `container`, the function takes the next free pair of the route for the
 * peer. The address is the port of the peer of that pair, on each address. The proxy in the container connects to the
 * host through the gateway of the Docker network.
 *
 * Each call takes a new pair, so call it one time for each peer. Two peers can listen at the same time.
 */
export function peerListen(env: Readonly<Record<string, string | undefined>> = process.env): PeerListen {
  const route = containerRouteOf(env);
  if (route === undefined) return { host: "127.0.0.1", port: 0 };
  const pair = route.pairs[leasePair(route.records, route.pairs.length)];
  if (pair === undefined) throw new Error("The lease is not a pair of the route.");
  watchPair(pair);
  return { host: "0.0.0.0", port: pair.peer };
}

/**
 * This function gives the address that a client connects to, for a peer that listens on `port` at `peerListen(env)`.
 * At the rung `process`, it is the port on the loopback address. At the rung `container`, it is the port of the proxy
 * of the pair of `port`. Only that port of the proxy connects to the peer. The function throws for a port that is the
 * port of a peer of no pair.
 */
export function peerAddress(port: number, env: Readonly<Record<string, string | undefined>> = process.env): PeerAddress {
  const route = containerRouteOf(env);
  if (route === undefined) return { host: "127.0.0.1", port, authority: `127.0.0.1:${String(port)}` };
  const pair = route.pairs.find((one) => one.peer === port);
  if (pair === undefined) throw new Error(`The port ${String(port)} is the port of a peer of no pair of the route. A peer listens at the address of peerListen.`);
  return { host: route.proxyHost, port: pair.proxy, authority: `${route.proxyHost}:${String(pair.proxy)}` };
}

/** A server that listens: a server of `node:net` or `node:http`, or a server of `ws`. */
export interface ListeningServer {
  address(): AddressInfo | string | null;
}

/** This function gives the address that a client connects to for the listening peer `server`, as `peerAddress` does. */
export function peerAddressOf(server: ListeningServer, env: Readonly<Record<string, string | undefined>> = process.env): PeerAddress {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The peer does not listen on a TCP port.");
  return peerAddress(address.port, env);
}

/**
 * This function starts a scripted server on the route of `env`. At the rung `container`, the server takes a pair of the
 * route. Its URLs are the URLs of the port of the proxy of that pair, from `peerAddress`. A new server at the rung
 * `process` has a new port too.
 */
export async function startPeer(options: ScriptedServerOptions, env: Readonly<Record<string, string | undefined>> = process.env): Promise<ScriptedServer> {
  if (containerRouteOf(env) === undefined) return startScriptedServer(options);
  const server = await startScriptedServer({ ...options, listen: peerListen(env) });
  const { authority } = peerAddress(server.port, env);
  return {
    url: `http://${authority}`,
    webSocketUrl: `ws://${authority}`,
    host: server.host,
    port: server.port,
    get requests() {
      return server.requests;
    },
    get webSockets() {
      return server.webSockets;
    },
    close: () => server.close(),
  };
}

/** This function gives the scripted server `server` of this process the form of a peer in another process. */
function asRemotePeer(server: ScriptedServer): RemotePeer {
  const records = { requests: server.requests, webSockets: server.webSockets };
  return {
    url: server.url,
    webSocketUrl: server.webSocketUrl,
    port: server.port,
    records: () => Promise.resolve(records),
    close: async () => {
      await server.close();
      return records;
    },
  };
}

/** This function tells if `error` is the refusal of the control server for a port that a peer has already. */
const isPortInUse = (error: unknown): boolean => error instanceof Error && error.message.includes("EADDRINUSE");

/**
 * This function starts a peer for `script` in the container of the route `route`. Each call to the control server has
 * a span and a duration.
 *
 * A process that stops before its `close` leaves its peer in the container. The lease of that pair ends with the
 * process, but the port stays in use. Then the control server refuses the port, and the function takes the next pair.
 */
async function startInContainer(script: PeerScript, route: ScriptRoute): Promise<RemotePeer> {
  for (;;) {
    // After the last free pair, the lease throws. Thus the loop ends.
    const pair = route.pairs[leasePair(route.leases, route.pairs.length)];
    if (pair === undefined) throw new Error("The lease is not a pair of the route.");
    const port = { "server.port": pair.peer };
    try {
      const peer = await observeWork("peer-start", port, () => startRemotePeer(route.control, { ...script, listen: { host: "0.0.0.0", port: pair.peer } }));
      watchPair(pair);
      const authority = `${route.proxyHost}:${String(pair.proxy)}`;
      const inContainer = `on port ${String(pair.peer)} in its container`;
      noteRouteEvent("peer", `started ${inContainer}`);
      return {
        port: peer.port,
        url: `http://${authority}`,
        webSocketUrl: `ws://${authority}`,
        records: () => {
          noteRouteEvent("peer", `was asked for its records ${inContainer}`);
          return observeWork("peer-records", port, () => peer.records());
        },
        close: () => {
          noteRouteEvent("peer", `was asked to stop ${inContainer}`);
          return observeWork("peer-close", port, () => peer.close());
        },
      };
    } catch (error) {
      if (!isPortInUse(error)) throw error;
    }
  }
}

/**
 * This function starts a peer whose script is data. With a control server in `env`, the peer operates in the container
 * of the peers. Without one, it operates in the test process, on the route of `startPeer`. In each case the URLs are
 * the URLs of the route, and `records` and `close` give the records of the peer.
 */
export async function startScriptPeer(script: PeerScript, env: Readonly<Record<string, string | undefined>> = process.env): Promise<RemotePeer> {
  const route = scriptRouteOf(env);
  return route === undefined ? asRemotePeer(await startPeer(script, env)) : startInContainer(script, route);
}

/** The path of the one response of a peer of `withBytesPeer`. */
const BYTES_PATH = "/ipc";

/**
 * This function starts a scripted peer on the route of `env`. The peer sends `bytes` as the body of one HTTP response.
 * The function gives the URL of that response to `use`, and it closes the peer after `use` ends. At the rung
 * `container`, the fault proxy splits and delays the response.
 */
export async function withBytesPeer<T>(bytes: Uint8Array, use: (url: string) => Promise<T>, env: Readonly<Record<string, string | undefined>> = process.env): Promise<T> {
  const peer = await startScriptPeer({ routes: [{ method: "GET", path: BYTES_PATH, replies: [{ status: 200, fields: { "content-type": "application/octet-stream" }, body: bytes }] }] }, env);
  try {
    return await use(`${peer.url}${BYTES_PATH}`);
  } finally {
    await peer.close();
  }
}
