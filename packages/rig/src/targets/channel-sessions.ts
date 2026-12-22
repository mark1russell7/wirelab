/**
 * The session targets of the clients with channels or namespaces of JSON events: `phoenix`, `@supabase/realtime-js`,
 * `pusher-js` and `socket.io-client`. The peer of each case sends one event and then one item after the end. The end is
 * a call of the client in the listener of the first event, or the end message of the peer.
 *
 * The first three clients operate on sockets in memory. `socket.io-client` operates on a WebSocket server of `ws`.
 */
import type { AddressInfo } from "node:net";
import { RealtimeClient, type WebSocketLikeConstructor } from "@supabase/realtime-js";
import { Socket as PhoenixSocket } from "phoenix";
import { io } from "socket.io-client";
import { WebSocketServer } from "ws";
import { withMemoryPusher } from "./memory-pusher.ts";
import { memorySockets, type MemoryPeer } from "./memory-socket.ts";
import { LATE_DELAY_MS, LATE_ITEM, pause, SESSION_WINDOW_MS, sessionLog, VALID_ITEM } from "./session-record.ts";
import type { SessionCase, SessionRun, SessionTarget } from "./target.ts";

/** The name of the event of each case. */
const EVENT = "rig";

/** This function gives the case of a call of the client that ends the session. */
const afterCall = (call: string): SessionCase => ({ after: "local close()", frame: "data", direction: "inbound", variant: call });

/** This function gives the cases of the end message of a peer. */
const afterEnd = (end: string): readonly SessionCase[] => [
  { after: "end-of-stream frame", frame: "data", direction: "inbound", variant: end },
  { after: "end-of-stream frame", frame: "trailer", direction: "inbound", variant: end },
  { after: "second end-of-stream", frame: "data", direction: "inbound", variant: end },
];

/** A message of a peer: an event with a value, or the end message. */
export type PeerItem = { readonly kind: "event"; readonly value: string } | { readonly kind: "end" };

/** This function gives the messages of the peer of a case, in order. */
export function peerItemsOf(one: SessionCase): readonly PeerItem[] {
  const valid: PeerItem = { kind: "event", value: VALID_ITEM };
  const late: PeerItem = { kind: "event", value: LATE_ITEM };
  const end: PeerItem = { kind: "end" };
  if (one.after === "local close()") return [valid, late];
  if (one.after === "second end-of-stream") return [valid, end, end, late];
  return [valid, end, one.frame === "trailer" ? end : late];
}

/** One message of a Phoenix channel: the join reference, the reference, the topic, the event and the payload. */
type PhoenixMessage = readonly [string | null, string | null, string, string, unknown];

/**
 * This function gives a Phoenix peer in memory. It accepts the join of a channel, and then sends the items of the case.
 * The end message is `phx_close`. `payload` gives the event and the payload of a value.
 */
const phoenixPeer =
  (one: SessionCase, payload: (value: string) => readonly [string, unknown]): MemoryPeer =>
  (socket, data) => {
    const [joinRef, ref, topic, event] = JSON.parse(data) as PhoenixMessage;
    if (event !== "phx_join") return;
    const send = (...message: PhoenixMessage): void => socket.deliver(JSON.stringify(message));
    send(joinRef, ref, topic, "phx_reply", { status: "ok", response: {} });
    for (const [index, item] of peerItemsOf(one).entries()) {
      setTimeout(() => {
        if (item.kind === "end") send(joinRef, null, topic, "phx_close", {});
        else send(null, null, topic, ...payload(item.value));
      }, index * LATE_DELAY_MS);
    }
  };

/** This function starts one case of `phoenix` and gives its record. */
async function runPhoenix(one: SessionCase): Promise<SessionRun> {
  const log = sessionLog();
  const { Socket } = memorySockets(phoenixPeer(one, (value) => [EVENT, { value }]));
  const client = new PhoenixSocket("ws://peer.invalid/socket", { transport: Socket });
  const channel = client.channel("room", {});
  channel.on(EVENT, (message: { readonly value: string }) => {
    log.item(message.value);
    if (one.after === "local close()" && message.value === VALID_ITEM) channel.leave();
  });
  channel.onClose(() => log.end("close"));
  try {
    client.connect();
    channel.join();
    await pause(SESSION_WINDOW_MS);
    return log.run();
  } finally {
    client.disconnect();
  }
}

/** This function starts one case of `@supabase/realtime-js` and gives its record. */
async function runRealtime(one: SessionCase): Promise<SessionRun> {
  const log = sessionLog();
  const { Socket } = memorySockets(phoenixPeer(one, (value) => ["broadcast", { type: "broadcast", event: EVENT, payload: { value } }]));
  const client = new RealtimeClient("ws://peer.invalid/realtime/v1", {
    params: { apikey: "anon" },
    transport: Socket as unknown as WebSocketLikeConstructor,
    logger: () => undefined,
  });
  const channel = client.channel("room");
  channel.on("broadcast", { event: EVENT }, (message) => {
    const { value } = message["payload"] as { readonly value: string };
    log.item(value);
    if (one.after === "local close()" && value === VALID_ITEM) void channel.unsubscribe();
  });
  try {
    channel.subscribe((status) => {
      if (status === "CLOSED") log.end("close");
    });
    await pause(SESSION_WINDOW_MS);
    return log.run();
  } finally {
    await client.disconnect();
  }
}

/** This function starts one case of `pusher-js` and gives its record. The protocol has no end message for a channel. */
function runPusher(one: SessionCase): Promise<SessionRun> {
  const log = sessionLog();
  const peer: MemoryPeer = (socket, data) => {
    const message = JSON.parse(data) as { readonly event: string };
    if (message.event !== "pusher:subscribe") return;
    const send = (event: string, value: unknown): void =>
      socket.deliver(JSON.stringify({ event, channel: "room", data: JSON.stringify(value) }));
    send("pusher_internal:subscription_succeeded", {});
    for (const [index, item] of peerItemsOf(one).entries()) {
      if (item.kind === "event") setTimeout(() => send(EVENT, { value: item.value }), index * LATE_DELAY_MS);
    }
  };
  return withMemoryPusher(peer, async (client) => {
    client.subscribe("room").bind(EVENT, (message: { readonly value: string }) => {
      log.item(message.value);
      if (message.value === VALID_ITEM) client.unsubscribe("room");
    });
    await pause(SESSION_WINDOW_MS);
    return log.run();
  });
}

/** This function starts one case of `socket.io-client` and gives its record. The packet `41` ends the namespace. */
async function runSocketIo(one: SessionCase): Promise<SessionRun> {
  const log = sessionLog();
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  server.on("connection", (socket) => {
    socket.send(`0${JSON.stringify({ sid: "rig", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`);
    socket.on("message", (data: Buffer) => {
      if (data.toString("utf8") !== "40") return;
      socket.send(`40${JSON.stringify({ sid: "rig-namespace" })}`);
      for (const item of peerItemsOf(one)) socket.send(item.kind === "end" ? "41" : `42${JSON.stringify([EVENT, item.value])}`);
    });
  });
  const client = io(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, {
    transports: ["websocket"],
    reconnection: false,
    forceNew: true,
  });
  client.on(EVENT, (value: string) => {
    log.item(value);
    if (one.after === "local close()" && value === VALID_ITEM) client.disconnect();
  });
  client.on("disconnect", () => log.end("disconnect"));
  try {
    await pause(SESSION_WINDOW_MS);
    return log.run();
  } finally {
    client.disconnect();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** The session targets of the clients with channels or namespaces. The variant is the call or the message that ends the session. */
export const channelSessionTargets: readonly SessionTarget[] = [
  {
    id: "phoenix/channel-session",
    package: "phoenix",
    version: "1.8.17",
    format: "json-ws",
    cases: [afterCall("leave()"), ...afterEnd("phx_close")],
    run: runPhoenix,
  },
  {
    id: "realtime-js/channel-session",
    package: "@supabase/realtime-js",
    version: "2.119.2",
    format: "json-ws",
    cases: [afterCall("unsubscribe()"), ...afterEnd("phx_close")],
    run: runRealtime,
  },
  {
    id: "pusher-js/channel-session",
    package: "pusher-js",
    version: "8.6.0",
    format: "json-ws",
    cases: [afterCall("unsubscribe()")],
    run: runPusher,
  },
  {
    id: "socket.io-client/namespace-session",
    package: "socket.io-client",
    version: "4.8.4",
    format: "json-ws",
    cases: [afterCall("disconnect()"), ...afterEnd("packet 41")],
    run: runSocketIo,
  },
];
