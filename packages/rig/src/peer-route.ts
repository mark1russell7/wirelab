/**
 * The route between a client and its scripted peer. At the rung `process`, the client connects to the scripted server
 * in the test process. At the rung `container`, the client connects to a fault proxy in a Docker container, and the
 * proxy connects to the scripted server. Thus the bytes of each call go across a real container network.
 *
 * The workflow sets the route with environment variables. Without `RIG_PROXY_PORTS`, the route is the rung `process`.
 */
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

/** The count of the peers of the rung `container`. The next peer takes the next port of the proxy. */
let peers = 0;

/**
 * This function starts a scripted server on the route of `env`. At the rung `container`, the URLs of the server are the
 * URLs of one port of the proxy. Each peer takes the next port. Thus a client does not use a pooled connection of an
 * earlier peer again. A new server at the rung `process` has a new port too.
 */
export async function startPeer(options: ScriptedServerOptions, env: Readonly<Record<string, string | undefined>> = process.env): Promise<ScriptedServer> {
  const route = containerRouteOf(env);
  if (route === undefined) return startScriptedServer(options);
  // The proxy in the container connects to the host through the gateway of the Docker network, so the server listens on each address.
  const server = await startScriptedServer({ ...options, listen: { host: "0.0.0.0", port: route.peerPort } });
  const port = route.proxyPorts[peers % route.proxyPorts.length];
  peers += 1;
  const authority = `${route.proxyHost}:${String(port)}`;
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
