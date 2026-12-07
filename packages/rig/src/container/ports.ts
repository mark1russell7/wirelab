/**
 * The ports of the rung `container`. The test process and the fault proxy in the container read the same ranges, so
 * this file imports no package.
 */

/** This function reads a port number, or throws an error with the name of the variable. */
export function portOf(name: string, text: string): number {
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`${name} has the port "${text}". A port is a whole number from 1 to 65535.`);
  return port;
}

/**
 * This function gives each port of the range `text`, for example `9200-9215`. It throws an error with the name of the
 * variable for a text that is not a range of ports.
 */
export function portRange(name: string, text: string): number[] {
  const match = /^(\d+)-(\d+)$/.exec(text);
  if (match === null) throw new Error(`${name} is "${text}". It is a range of ports, for example 9200-9215.`);
  const first = portOf(name, match[1] ?? "");
  const last = portOf(name, match[2] ?? "");
  if (last < first) throw new Error(`${name} is "${text}". The first port comes before the last port.`);
  return Array.from({ length: last - first + 1 }, (_, at) => first + at);
}

/** One pair of ports of the route of the rung `container`. */
export interface PortPair {
  /** The port of the proxy. A client connects to it. */
  readonly proxy: number;
  /** The port of the peer. Only the proxy on the port `proxy` connects to it. */
  readonly peer: number;
}

/**
 * This function gives the pairs of the two ranges of ports `proxyText` and `peerText`. The port at each place of the
 * range of the proxy goes with the port at the same place of the range of the peers. Thus a port of the proxy has one
 * port of a peer, and no other port of the proxy connects to that port. The function throws when the ranges have
 * different lengths, or when one port is in the two ranges. The error has the names of the variables.
 */
export function portPairs(proxyName: string, proxyText: string, peerName: string, peerText: string): PortPair[] {
  const proxies = portRange(proxyName, proxyText);
  const peers = portRange(peerName, peerText);
  if (proxies.length !== peers.length) {
    throw new Error(`${proxyName} is "${proxyText}" and ${peerName} is "${peerText}". The two ranges have the same count of ports.`);
  }
  if (proxies.some((port) => peers.includes(port))) {
    throw new Error(`${proxyName} is "${proxyText}" and ${peerName} is "${peerText}". No port is in the two ranges.`);
  }
  return proxies.map((proxy, at) => ({ proxy, peer: peers[at] ?? proxy }));
}
