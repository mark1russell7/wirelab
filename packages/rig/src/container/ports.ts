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
