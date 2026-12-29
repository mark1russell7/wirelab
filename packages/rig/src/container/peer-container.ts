/**
 * The container of the peers, as the start scripts of the rungs `container` and `kind` see it. The program of the
 * container is `rigor-peer` of `@mark1russell7/rigor-testkit`: a control server that starts one scripted server for each
 * script that a test sends. This file imports no package, because the start scripts operate before the tests.
 */

/** The path of the program of the container, from the folder of the rig package. */
export const PEER_CLI = "node_modules/@mark1russell7/rigor-testkit/build/peer-cli.js";

/** The route to the peers with a script, as a start script gives it to the tests. */
export interface ScriptEnv {
  /** The URL of the control server, as the test process sees it. */
  readonly control: string;
  /** The range of the ports of the proxy. */
  readonly proxyPorts: string;
  /** The range of the ports of the peers in their container. */
  readonly peerPorts: string;
  /** The address of the container of the peers, as the proxy sees it. */
  readonly peerHost: string;
}

/** This function gives the lines of the route `route` for the file `GITHUB_ENV`. */
export function scriptEnvOf(route: ScriptEnv): string {
  return [
    `RIG_SCRIPT_CONTROL=${route.control}`,
    `RIG_SCRIPT_PROXY_PORTS=${route.proxyPorts}`,
    `RIG_SCRIPT_PEER_PORTS=${route.peerPorts}`,
    `RIG_SCRIPT_PEER_HOST=${route.peerHost}`,
    "",
  ].join("\n");
}

/** This function gives the port of the control server from its start line `line`, or undefined for a different line. */
export function controlOf(line: string): number | undefined {
  if (!line.startsWith("{")) return undefined;
  try {
    const { port } = JSON.parse(line) as { readonly port?: unknown };
    return typeof port === "number" ? port : undefined;
  } catch {
    // The line is not the start line, because the start line is JSON.
    return undefined;
  }
}
