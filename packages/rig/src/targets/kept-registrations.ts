/**
 * The targets of C006: a registration that stays after its operation ends. Each case starts N cycles of an operation on
 * a peer in memory. It gives the growth of a registration count from the first cycle to the last cycle.
 *
 * Each target also operates on a WebSocket peer on the route. There, the ledger of the peer gives the open connections
 * after each cycle. The case also gives the growth of that count.
 */
import { RealtimeClient, type WebSocketLikeConstructor } from "@supabase/realtime-js";
import { quietWithin, type ConnectionLedger } from "@mark1russell7/rigor-testkit/http";
import { createClient } from "graphql-ws";
import { outcomeOf } from "../outcome.ts";
import type { IpcVia } from "./ipc-read.ts";
import { memorySockets } from "./memory-socket.ts";
import { routeSockets, type RouteSockets } from "./route-socket.ts";
import type { ValueCase, ValueTarget } from "./target.ts";
import { until } from "./until.ts";

/** The time limit of each case in memory, in milliseconds. */
const LIMIT_MS = 10_000;

/**
 * The time limit of each case on the route, in milliseconds. A cycle that keeps its connection waits the full window
 * `SETTLE_MS` of the ledger, so 20 cycles take 4 s more.
 */
const ROUTE_LIMIT_MS = 20_000;

/** The time in ms after a cycle in which each connection that the cycle ends must end. */
const SETTLE_MS = 200;

/** The count of cycles of each case. */
const CYCLES = 20;

/** The kind of cycle of a case. */
type Cycle = "early break" | "iterator throw()" | "reconnect" | "subscribe/complete";

/** The registration that a case counts. */
type Registration = "message handler" | "subscriber map entry";

/** The values of a case on a peer in memory that keeps no registration. */
const NO_GROWTH = ["growth 0"] as const;

/** The values of a case on a peer on the route that keeps no registration and no connection. */
const NO_GROWTH_ON_ROUTE = ["growth 0", "connections growth 0"] as const;

/** This function gives the case of `call`. The detail starts with the cycle, so each line names it. */
function cycleCase(via: IpcVia, cycle: Cycle, registration: Registration, what: string, call: () => Promise<readonly string[]>, control = false): ValueCase {
  return {
    dims: { cycle, n: String(CYCLES), registration },
    detail: `${cycle} | ${what}`,
    ...(control ? { control: true } : {}),
    expected: via === "memory" ? NO_GROWTH : NO_GROWTH_ON_ROUTE,
    run: () => outcomeOf(call, via === "memory" ? LIMIT_MS : ROUTE_LIMIT_MS),
  };
}

/** This function gives a promise that settles after `ms` milliseconds. */
const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** This function gives the growth of `counts` from the first count to the last count. */
const growthOf = (counts: readonly number[]): number => (counts.at(-1) ?? 0) - (counts[0] ?? 0);

/** This function gives the growth of `counts` from the first count to the last count. */
const growth = (counts: readonly number[]): string[] => [`growth ${String(growthOf(counts))}`];

/**
 * This function gives the number of connections of `ledger` that stay open in the `SETTLE_MS` after the call. The gate
 * stops early when no connection is open.
 */
async function openAfterCycle(ledger: ConnectionLedger): Promise<number> {
  const report = await quietWithin(ledger.events(), { after: ledger.now(), limitMs: SETTLE_MS });
  return report.open.length;
}

/**
 * This function gives the values of a case on the route. They are the growth of the registration count `counts` and
 * the growth of the count of open connections `connections`.
 */
const routeGrowth = (counts: readonly number[], connections: readonly number[]): string[] => [...growth(counts), `connections growth ${String(growthOf(connections))}`];

/** The peer side of a connection that a peer function of this file uses: in memory or on the route. */
interface PeerSide {
  deliver(data: string): void;
}

/** This function gives the peer of a `graphql-ws` client. It counts each subscription that has no `complete` in `open`. */
function graphqlPeer(open: Set<string>, onPong: () => void = () => undefined): (socket: PeerSide, raw: string) => void {
  return (socket, raw) => {
    const message = JSON.parse(raw) as { readonly id?: string; readonly type: string };
    if (message.type === "connection_init") socket.deliver(JSON.stringify({ type: "connection_ack" }));
    if (message.type === "subscribe" && message.id !== undefined) {
      open.add(message.id);
      socket.deliver(JSON.stringify({ id: message.id, type: "next", payload: { data: { a: 1 } } }));
    }
    if (message.type === "complete" && message.id !== undefined) open.delete(message.id);
    if (message.type === "pong") onPong();
  };
}

/** This function ends the iterator `iterator` of one cycle with `end`. */
async function endIterator(iterator: AsyncIterableIterator<unknown>, end: "return" | "throw"): Promise<void> {
  if (end === "return") await iterator.return?.();
  else await iterator.throw?.(new Error("the caller ends the iterator"));
}

/**
 * This function starts `CYCLES` cycles of `iterate()` of a `graphql-ws` client. Each cycle reads one value, and then
 * ends the iterator with `end`. The peer counts each subscription that has no `complete`.
 */
async function iterateCycles(end: "return" | "throw"): Promise<readonly string[]> {
  const open = new Set<string>();
  const counts: number[] = [];
  const { Socket } = memorySockets(graphqlPeer(open));
  const client = createClient({ url: "ws://peer.invalid/graphql", webSocketImpl: Socket, lazy: false });
  try {
    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      const iterator = client.iterate({ query: "subscription { a }" });
      await iterator.next();
      await endIterator(iterator, end);
      await tick();
      counts.push(open.size);
    }
    return growth(counts);
  } finally {
    await client.dispose();
  }
}

/**
 * This function starts the cycles of `iterateCycles` on a WebSocket peer on the route. After each cycle, the peer sends
 * a ping, and the client answers with a pong. TCP keeps the order, so each frame of the cycle came before the pong.
 */
async function routeIterateCycles(end: "return" | "throw"): Promise<readonly string[]> {
  const open = new Set<string>();
  let pongs = 0;
  const route = await routeSockets(graphqlPeer(open, () => (pongs += 1)));
  const client = createClient({ url: "ws://peer.invalid/graphql", webSocketImpl: route.Socket, lazy: false });
  const counts: number[] = [];
  const connections: number[] = [];
  try {
    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      const iterator = client.iterate({ query: "subscription { a }" });
      await iterator.next();
      await endIterator(iterator, end);
      const want = pongs + 1;
      route.peers.at(-1)?.deliver(JSON.stringify({ type: "ping" }));
      await until("the pong of the client", () => pongs >= want, 2_000);
      counts.push(open.size);
      connections.push(await openAfterCycle(route.ledger));
    }
    return routeGrowth(counts, connections);
  } finally {
    await client.dispose();
    await route.close();
  }
}

/**
 * This function gives the target `graphql-ws/iterate` on a peer of `via`. The iterator of `client.iterate()` ends its
 * subscription on `return()`. The subscription of a `throw()` stays open on the peer.
 */
export function graphqlWsIterateTargetOf(via: IpcVia): ValueTarget {
  const run = via === "memory" ? iterateCycles : routeIterateCycles;
  return {
    id: "graphql-ws/iterate",
    package: "graphql-ws",
    version: "6.4.3",
    cases: [
      cycleCase(via, "early break", "subscriber map entry", "iterate() and return()", () => run("return"), true),
      cycleCase(via, "iterator throw()", "subscriber map entry", "iterate() and throw()", () => run("throw")),
    ],
  };
}

/** The target `graphql-ws/iterate` on a peer in memory. */
export const graphqlWsIterateTarget: ValueTarget = graphqlWsIterateTargetOf("memory");

/** The fields of a Phoenix frame that the peer reads. The serializer of version 2 sends an array. */
function phoenixFrame(raw: string): { readonly joinRef: unknown; readonly ref: unknown; readonly topic: unknown; readonly event: unknown } {
  const frame = JSON.parse(raw) as unknown;
  if (Array.isArray(frame)) return { joinRef: frame[0], ref: frame[1], topic: frame[2], event: frame[3] };
  const one = frame as { readonly join_ref?: unknown; readonly ref?: unknown; readonly topic?: unknown; readonly event?: unknown };
  return { joinRef: one.join_ref, ref: one.ref, topic: one.topic, event: one.event };
}

/** The peer of a Realtime client: it gives an `ok` reply to each join, leave, heartbeat and token frame. */
const realtimePeer = (socket: PeerSide, raw: string): void => {
  const frame = phoenixFrame(raw);
  if (["phx_join", "phx_leave", "heartbeat", "access_token"].includes(String(frame.event))) {
    socket.deliver(JSON.stringify([frame.joinRef ?? null, frame.ref, frame.topic, "phx_reply", { status: "ok", response: {} }]));
  }
};

/** The part of the Phoenix socket of a Realtime client that the target reads: the lists of its state callbacks. */
interface PhoenixCallbacks {
  readonly stateChangeCallbacks: Readonly<Record<string, readonly unknown[]>>;
}

/** This function gives the count of the message callbacks of the Phoenix socket of `client`. */
function messageCallbacks(client: RealtimeClient): number {
  const adapter = (client as unknown as { readonly socketAdapter: { getSocket(): PhoenixCallbacks } }).socketAdapter;
  return adapter.getSocket().stateChangeCallbacks["message"]?.length ?? 0;
}

/**
 * This function starts `CYCLES` cycles of `cycle` on a Realtime client on a peer of `via`. A cycle `reconnect` is
 * `connect()` and `disconnect()`, and counts the message callbacks of the socket. A cycle `subscribe/complete` joins a
 * channel and removes it, and counts the channels of the client. On the route, the case also counts the open
 * connections of the peer after each cycle.
 */
async function realtimeCycles(cycle: "reconnect" | "subscribe/complete", via: IpcVia): Promise<readonly string[]> {
  const route: RouteSockets | undefined = via === "wire" ? await routeSockets(realtimePeer) : undefined;
  const client = new RealtimeClient("ws://peer.invalid/realtime/v1", {
    params: { apikey: "anon" },
    transport: (route?.Socket ?? memorySockets(realtimePeer).Socket) as unknown as WebSocketLikeConstructor,
    logger: () => undefined,
  });
  const counts: number[] = [];
  const connections: number[] = [];
  try {
    for (let one = 0; one < CYCLES; one += 1) {
      if (cycle === "reconnect") {
        client.connect();
        await until("the connection of the RealtimeClient", () => client.isConnected(), 2_000);
        await client.disconnect();
        await until("the disconnection of the RealtimeClient", () => !client.isConnected(), 2_000);
        counts.push(messageCallbacks(client));
      } else {
        const channel = client.channel(`room-${String(one)}`);
        await new Promise<void>((resolve) => channel.subscribe((status) => status === "SUBSCRIBED" && resolve()));
        await client.removeChannel(channel);
        counts.push(client.getChannels().length);
      }
      if (route !== undefined) connections.push(await openAfterCycle(route.ledger));
    }
    return route === undefined ? growth(counts) : routeGrowth(counts, connections);
  } finally {
    await client.disconnect();
    await route?.close();
  }
}

/**
 * This function gives the target `@supabase/realtime-js/connect` on a peer of `via`. A channel that the client removes
 * leaves no entry. Each `connect()` adds the connection handlers to the socket again.
 */
export function realtimeConnectTargetOf(via: IpcVia): ValueTarget {
  return {
    id: "@supabase/realtime-js/connect",
    package: "@supabase/realtime-js",
    version: "2.119.2",
    cases: [
      cycleCase(via, "subscribe/complete", "subscriber map entry", "subscribe() and removeChannel()", () => realtimeCycles("subscribe/complete", via), true),
      cycleCase(via, "reconnect", "message handler", "connect() and disconnect()", () => realtimeCycles("reconnect", via)),
    ],
  };
}

/** The target `@supabase/realtime-js/connect` on a peer in memory. */
export const realtimeConnectTarget: ValueTarget = realtimeConnectTargetOf("memory");

/** The targets of C006, in the order of the report. */
export const keptRegistrationTargets: readonly ValueTarget[] = [graphqlWsIterateTarget, realtimeConnectTarget];

/** This function gives the targets of C006 on a WebSocket peer on the route, in the order of the report. */
export function wireKeptRegistrationTargets(): ValueTarget[] {
  return [graphqlWsIterateTargetOf("wire"), realtimeConnectTargetOf("wire")];
}
