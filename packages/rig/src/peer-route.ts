/**
 * The route between a client and its scripted peer. At the rung `process`, the client connects to the scripted server
 * in the test process. At the rung `container`, the client connects to a fault proxy in a Docker container, and the
 * proxy connects to the scripted server. Thus the bytes of each call go across a real container network.
 *
 * The workflow sets the route with environment variables. Without `RIG_PROXY_PORTS`, the route is the rung `process`.
 *
 * This file is the one home of the route. `startPeer` starts a scripted server on it. A target with its own server takes
 * its listen address from `peerListen` and the address of its URLs from `peerAddress`.
 */
import type { AddressInfo } from "node:net";
import { threadId } from "node:worker_threads";
import { startScriptedServer, type ScriptedServer, type ScriptedServerOptions } from "@mark1russell7/rigor-testkit/http";
import { portOf, portRange } from "./container/ports.ts";

/** The route of the rung `container`. */
export interface ContainerRoute {
  /** The fixed port of the scripted server. The proxy connects to it. */
  readonly peerPort: number;
  /** The host of the ports of the proxy, as the test process sees them. */
  readonly proxyHost: string;
  /** The ports of the proxy. Each port goes to the scripted server. */
  readonly proxyPorts: readonly number[];
  /** The folder where the proxy writes its records, or undefined. */
  readonly records: string | undefined;
}

/**
 * This function reads the route of the rung `container` from `env`. `RIG_PROXY_PORTS` is a range, for example `9200-9215`.
 * `RIG_PEER_PORT` is the port of the scripted server. The function gives undefined when `RIG_PROXY_PORTS` has no value.
 */
export function containerRouteOf(env: Readonly<Record<string, string | undefined>>): ContainerRoute | undefined {
  const ports = env["RIG_PROXY_PORTS"];
  if (ports === undefined || ports === "") return undefined;
  const proxyPorts = portRange("RIG_PROXY_PORTS", ports);
  const peer = env["RIG_PEER_PORT"];
  if (peer === undefined || peer === "") throw new Error("RIG_PROXY_PORTS has a value, so RIG_PEER_PORT needs a value too.");
  const peerPort = portOf("RIG_PEER_PORT", peer);
  return {
    peerPort,
    proxyHost: env["RIG_PROXY_HOST"] ?? "127.0.0.1",
    proxyPorts,
    records: env["RIG_PROXY_RECORDS"],
  };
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
 * This function gives the address where a peer listens on the route of `env`. At the rung `process`, it is a free port
 * of the loopback address. At the rung `container`, it is the port `RIG_PEER_PORT` on each address. The proxy in the
 * container connects to the host through the gateway of the Docker network.
 */
export function peerListen(env: Readonly<Record<string, string | undefined>> = process.env): PeerListen {
  const route = containerRouteOf(env);
  return route === undefined ? { host: "127.0.0.1", port: 0 } : { host: "0.0.0.0", port: route.peerPort };
}

/** The count of the peers of the rung `container`. The next peer takes the next port of the proxy. */
let peers = 0;

/**
 * This function gives the address that a client connects to, for a peer that listens on `port` at `peerListen(env)`.
 * At the rung `process`, it is the port on the loopback address. At the rung `container`, it is one port of the proxy.
 * Each peer takes the next port. Thus a client does not use a pooled connection of an earlier peer again.
 *
 * A worker of a scenario has its own count, so the first port of a worker comes from its thread id. Thus the workers
 * of a run use each port of the proxy too.
 */
export function peerAddress(port: number, env: Readonly<Record<string, string | undefined>> = process.env): PeerAddress {
  const route = containerRouteOf(env);
  if (route === undefined) return { host: "127.0.0.1", port, authority: `127.0.0.1:${String(port)}` };
  const proxyPort = route.proxyPorts[(threadId + peers) % route.proxyPorts.length] ?? port;
  peers += 1;
  return { host: route.proxyHost, port: proxyPort, authority: `${route.proxyHost}:${String(proxyPort)}` };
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
 * This function starts a scripted server on the route of `env`. At the rung `container`, the URLs of the server are the
 * URLs of one port of the proxy, from `peerAddress`. A new server at the rung `process` has a new port too.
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

/** The path of the one response of a peer of `withBytesPeer`. */
const BYTES_PATH = "/ipc";

/**
 * This function starts a scripted peer on the route of `env`. The peer sends `bytes` as the body of one HTTP response.
 * The function gives the URL of that response to `use`, and it closes the peer after `use` ends. At the rung
 * `container`, the fault proxy splits and delays the response.
 */
export async function withBytesPeer<T>(bytes: Uint8Array, use: (url: string) => Promise<T>, env: Readonly<Record<string, string | undefined>> = process.env): Promise<T> {
  const peer = await startPeer({ routes: [{ method: "GET", path: BYTES_PATH, replies: [{ status: 200, fields: { "content-type": "application/octet-stream" }, body: bytes }] }] }, env);
  try {
    return await use(`${peer.url}${BYTES_PATH}`);
  } finally {
    await peer.close();
  }
}
