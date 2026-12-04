/**
 * The targets of C006: a registration that stays after its operation ends. Each case starts N cycles of an operation on
 * a peer in memory. It gives the growth of a registration count from the first cycle to the last cycle.
 */
import { RealtimeClient, type WebSocketLikeConstructor } from "@supabase/realtime-js";
import { createClient } from "graphql-ws";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The count of cycles of each case. */
const CYCLES = 20;

/** The kind of cycle of a case. */
type Cycle = "early break" | "iterator throw()" | "reconnect" | "subscribe/complete";

/** The registration that a case counts. */
type Registration = "message handler" | "subscriber map entry";

/** This function gives the case of `call`. The detail starts with the cycle, so each line names it. */
function cycleCase(cycle: Cycle, registration: Registration, what: string, call: () => Promise<readonly string[]>, control = false): ValueCase {
  return {
    dims: { cycle, n: String(CYCLES), registration },
    detail: `${cycle} | ${what}`,
    ...(control ? { control: true } : {}),
    expected: ["growth 0"],
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/** This function gives a promise that settles after `ms` milliseconds. */
const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** This function waits until `done` gives true, for at most 50 ticks. */
async function until(done: () => boolean): Promise<void> {
  for (let waited = 0; waited < 50 && !done(); waited += 1) await tick();
}

/** The peer of a `MemorySocket`: it gets each frame that the client sends. */
type Peer = (socket: MemorySocket, data: string) => void;

/** The peer of the next `MemorySocket`. Each case sets it before its client opens a socket. */
let nextPeer: Peer = () => undefined;

/**
 * A `WebSocket` in memory. It opens after one timer, and gives each frame of the client to its peer after one timer.
 * No frame leaves the process.
 */
class MemorySocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "arraybuffer";
  readonly protocol: string;
  readonly url: string;
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: string }) => void) | null = null;
  private readonly peer = nextPeer;

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocol = Array.isArray(protocols) ? (protocols[0] ?? "") : (protocols ?? "");
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
    }, 1);
  }

  send(data: string): void {
    setTimeout(() => this.peer(this, data), 1);
  }

  /** This method gives `data` to the client, if the socket is open. */
  deliver(data: string): void {
    if (this.readyState === 1) this.onmessage?.({ data });
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ code, reason, wasClean: true }), 1);
  }

  addEventListener(): void {}

  removeEventListener(): void {}
}

/** This function gives the growth of `counts` from the first count to the last count. */
const growth = (counts: readonly number[]): string[] => [`growth ${String((counts.at(-1) ?? 0) - (counts[0] ?? 0))}`];

/**
 * This function starts `CYCLES` cycles of `iterate()` of a `graphql-ws` client. Each cycle reads one value, and then
 * ends the iterator with `end`. The peer counts each subscription that has no `complete`.
 */
async function iterateCycles(end: "return" | "throw"): Promise<readonly string[]> {
  const open = new Set<string>();
  const counts: number[] = [];
  nextPeer = (socket, raw) => {
    const message = JSON.parse(raw) as { readonly id?: string; readonly type: string };
    if (message.type === "connection_init") socket.deliver(JSON.stringify({ type: "connection_ack" }));
    if (message.type === "subscribe" && message.id !== undefined) {
      open.add(message.id);
      socket.deliver(JSON.stringify({ id: message.id, type: "next", payload: { data: { a: 1 } } }));
    }
    if (message.type === "complete" && message.id !== undefined) open.delete(message.id);
  };
  const client = createClient({ url: "ws://peer.invalid/graphql", webSocketImpl: MemorySocket, lazy: false });
  try {
    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      const iterator = client.iterate({ query: "subscription { a }" });
      await iterator.next();
      if (end === "return") await iterator.return?.();
      else await iterator.throw?.(new Error("the caller ends the iterator"));
      await tick();
      counts.push(open.size);
    }
    return growth(counts);
  } finally {
    await client.dispose();
  }
}

/**
 * The target `graphql-ws/iterate`. The iterator of `client.iterate()` ends its subscription on `return()`. The
 * subscription of a `throw()` stays open on the peer.
 */
export const graphqlWsIterateTarget: ValueTarget = {
  id: "graphql-ws/iterate",
  package: "graphql-ws",
  version: "6.4.3",
  cases: [
    cycleCase("early break", "subscriber map entry", "iterate() and return()", () => iterateCycles("return"), true),
    cycleCase("iterator throw()", "subscriber map entry", "iterate() and throw()", () => iterateCycles("throw")),
  ],
};

/** The fields of a Phoenix frame that the peer reads. The serializer of version 2 sends an array. */
function phoenixFrame(raw: string): { readonly joinRef: unknown; readonly ref: unknown; readonly topic: unknown; readonly event: unknown } {
  const frame = JSON.parse(raw) as unknown;
  if (Array.isArray(frame)) return { joinRef: frame[0], ref: frame[1], topic: frame[2], event: frame[3] };
  const one = frame as { readonly join_ref?: unknown; readonly ref?: unknown; readonly topic?: unknown; readonly event?: unknown };
  return { joinRef: one.join_ref, ref: one.ref, topic: one.topic, event: one.event };
}

/** The peer of a Realtime client: it gives an `ok` reply to each join, leave, heartbeat and token frame. */
const realtimePeer: Peer = (socket, raw) => {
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
 * This function starts `CYCLES` cycles of `cycle` on a Realtime client. A cycle `reconnect` is `connect()` and
 * `disconnect()`, and counts the message callbacks of the socket. A cycle `subscribe/complete` joins a channel and
 * removes it, and counts the channels of the client.
 */
async function realtimeCycles(cycle: "reconnect" | "subscribe/complete"): Promise<readonly string[]> {
  nextPeer = realtimePeer;
  const client = new RealtimeClient("ws://peer.invalid/realtime/v1", {
    params: { apikey: "anon" },
    transport: MemorySocket as unknown as WebSocketLikeConstructor,
    logger: () => undefined,
  });
  const counts: number[] = [];
  try {
    for (let one = 0; one < CYCLES; one += 1) {
      if (cycle === "reconnect") {
        client.connect();
        await until(() => client.isConnected());
        await client.disconnect();
        await until(() => !client.isConnected());
        counts.push(messageCallbacks(client));
      } else {
        const channel = client.channel(`room-${String(one)}`);
        await new Promise<void>((resolve) => channel.subscribe((status) => status === "SUBSCRIBED" && resolve()));
        await client.removeChannel(channel);
        counts.push(client.getChannels().length);
      }
    }
    return growth(counts);
  } finally {
    await client.disconnect();
  }
}

/**
 * The target `@supabase/realtime-js/connect`. A channel that the client removes leaves no entry. Each `connect()`
 * adds the connection handlers to the socket again.
 */
export const realtimeConnectTarget: ValueTarget = {
  id: "@supabase/realtime-js/connect",
  package: "@supabase/realtime-js",
  version: "2.119.2",
  cases: [
    cycleCase("subscribe/complete", "subscriber map entry", "subscribe() and removeChannel()", () => realtimeCycles("subscribe/complete"), true),
    cycleCase("reconnect", "message handler", "connect() and disconnect()", () => realtimeCycles("reconnect")),
  ],
};

/** The targets of C006, in the order of the report. */
export const keptRegistrationTargets: readonly ValueTarget[] = [graphqlWsIterateTarget, realtimeConnectTarget];
