/**
 * The last events of a route with a fault proxy, for the error of a cell that gives no result (`src/cell-limit.ts`).
 * The route has three parts: the client, the peer and the pod of the proxy. This module keeps the last event of each.
 *
 * The clients and the peers are libraries, so the module does not change them. Node.js publishes each new socket on the
 * diagnostics channels `net.client.socket` and `net.server.socket`. The module keeps only the sockets on the ports of a
 * pair in use. `watchPair` adds a pair, and `src/peer-route.ts` uses it for each peer. At the rung `process` nothing
 * uses it, so the module does nothing there.
 *
 * A worker thread has its own copy of this module, with the sockets of that thread.
 */
import { subscribe } from "node:diagnostics_channel";
import { errorMonitor } from "node:events";
import type { Socket } from "node:net";
import type { PortPair } from "./container/ports.ts";

/** A part of the route. */
export type RoutePart = "client" | "peer" | "pod";

/** The parts of the route, in the order of the text of the last events. */
const PARTS: readonly RoutePart[] = ["client", "peer", "pod"];

/** One event of a part of the route. */
interface RouteEvent {
  readonly text: string;
  /** The time of the event on the clock of `performance.now()`. */
  readonly at: number;
  /** The start of the socket of the event. A late event of an earlier cell has a socket from before the cell. */
  readonly born: number;
}

/** One socket of the route in this thread. */
export interface RouteSocket {
  readonly part: "client" | "peer";
  /** The port of the proxy for a socket of the client, and the port of the peer for a socket of the peer. */
  readonly port: number;
  readonly socket: Socket;
  /** The time of the first event of the socket on the clock of `performance.now()`. */
  readonly born: number;
}

/** The count of the events that the module keeps for each part. */
const KEPT_EVENTS = 100;

/** The last events of each part, in order. */
const events: Readonly<Record<RoutePart, RouteEvent[]>> = { client: [], peer: [], pod: [] };

/** The ports of the proxy and the ports of the peers of the pairs in use. */
const proxyPorts = new Set<number>();
const peerPorts = new Set<number>();

/** The sockets of the route whose other end did not close them, as this thread knows. */
const held = new Set<RouteSocket>();

/** This function records the event `text` of the part `part`. `born` is the start of the socket of the event. */
export function noteRouteEvent(part: RoutePart, text: string, born?: number): void {
  const at = performance.now();
  events[part].push({ text, at, born: born ?? at });
  if (events[part].length > KEPT_EVENTS) events[part].shift();
}

/** This function gives the text of the port of a socket, for its events. */
const portText = (one: RouteSocket): string => (one.part === "client" ? `port ${String(one.port)} of the proxy` : `port ${String(one.port)} of the peer`);

/** This function records each event of `one` from this time. The listeners read no data and keep no error from the client. */
function follow(one: RouteSocket): void {
  const { part, socket, born } = one;
  held.add(one);
  socket.once("end", () => {
    held.delete(one);
    noteRouteEvent(part, `the other end closed the connection on the ${portText(one)}`, born);
  });
  socket.once(errorMonitor, (error: Error) => noteRouteEvent(part, `error on the ${portText(one)}: ${error.message}`, born));
  socket.once("close", () => {
    held.delete(one);
    noteRouteEvent(part, `closed on the ${portText(one)}`, born);
  });
}

/** This function follows the socket `socket` of a client when it connects to a port of the proxy. */
function onClientSocket(socket: Socket): void {
  let one: RouteSocket | undefined;
  socket.on("connectionAttempt", (_address: string, port: number) => {
    if (!proxyPorts.has(port)) return;
    if (one === undefined) follow((one = { part: "client", port, socket, born: performance.now() }));
    noteRouteEvent("client", `connects to the ${portText(one)}`, one.born);
  });
  socket.once("connect", () => {
    if (one !== undefined) noteRouteEvent("client", `connected to the ${portText(one)}`, one.born);
  });
}

/** This function follows the socket `socket` of a server when the server is a peer of the route. */
function onServerSocket(socket: Socket): void {
  const port = socket.localPort;
  if (port === undefined || !peerPorts.has(port)) return;
  const one: RouteSocket = { part: "peer", port, socket, born: performance.now() };
  follow(one);
  noteRouteEvent("peer", `accepted a connection on the ${portText(one)}`, one.born);
}

/** This value is true after the module subscribed to the channels. */
let subscribed = false;

/** This function adds the pair `pair` to the pairs in use. The peer of the pair can be in this process or in a container. */
export function watchPair(pair: PortPair): void {
  proxyPorts.add(pair.proxy);
  peerPorts.add(pair.peer);
  if (subscribed) return;
  subscribed = true;
  subscribe("net.client.socket", (message) => onClientSocket((message as { readonly socket: Socket }).socket));
  subscribe("net.server.socket", (message) => onServerSocket((message as { readonly socket: Socket }).socket));
}

/** This function gives the sockets of the route that no end closed, as this thread knows. */
export function heldRouteSockets(): readonly RouteSocket[] {
  return [...held];
}

/**
 * This function ends each socket of `sockets` that no end closed. Its client or its peer gets a reset of the connection,
 * as from a host that has no such connection. The function gives the count of these sockets.
 */
export function resetRouteSockets(sockets: readonly RouteSocket[]): number {
  const lost = sockets.filter((one) => held.has(one) && !one.socket.destroyed);
  for (const { socket } of lost) {
    // An error with no listener stops the process. A socket with no listener gets its close event only.
    socket.destroy(socket.listenerCount("error") > 0 ? Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read" }) : undefined);
  }
  return lost.length;
}

/**
 * This function gives the last event of each part as one text. It leaves out each socket from before the time `since` of
 * `performance.now()`, because an earlier cell started it.
 */
export function lastRouteEvents(since: number): string {
  const now = performance.now();
  return PARTS.map((part) => {
    const event = events[part].findLast((one) => one.born >= since);
    const text = event === undefined ? "no event" : `${event.text}, ${((now - event.at) / 1000).toFixed(1)} s before the limit`;
    const open = [...held].filter((one) => one.part === part && one.born >= since).length;
    return `Last event of the ${part}: ${text}${part === "pod" ? "" : ` (${String(open)} open)`}.`;
  }).join(" ");
}
