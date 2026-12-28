/**
 * The adapters of the clients with JSON over a socket. The peer of each adapter knows only the messages that an echo
 * needs: the handshake, the join of a channel, and one call.
 */
import { createRequire } from "node:module";
import { HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { RealtimeClient, type WebSocketLikeConstructor } from "@supabase/realtime-js";
import { createBirpc } from "birpc";
import { Network, WebSocketProvider } from "ethers";
import { createClient as createGraphqlClient } from "graphql-ws";
import { Socket as PhoenixSocket } from "phoenix";
import { io } from "socket.io-client";
import { createClient as createViemClient, webSocket as viemWebSocket } from "viem";
import { WebSocket as WsSocket } from "ws";
import { echoOver, replyQueue, type EchoAdapter, type EchoProtocol } from "./adapter.ts";
import { Pusher } from "./memory-pusher.ts";

/** This function reads the JSON text of `frame`. */
const parse = <T>(frame: Buffer): T => JSON.parse(frame.toString("utf8")) as T;

/** The record separator at the end of each message of the JSON hub protocol of SignalR. */
const SEPARATOR = "\x1e";

/** The hub protocol of SignalR: the handshake, and a completion with the argument of the call. */
const hubProtocol = (): EchoProtocol => ({
  answer: (frame, out) => {
    for (const text of frame.toString("utf8").split(SEPARATOR).filter((one) => one !== "")) {
      const message = JSON.parse(text) as { readonly protocol?: string; readonly type?: number; readonly invocationId?: string; readonly arguments?: readonly unknown[] };
      if (message.protocol !== undefined) out.send(`{}${SEPARATOR}`);
      if (message.type === 1) out.reply(`${JSON.stringify({ type: 3, invocationId: message.invocationId, result: message.arguments?.[0] })}${SEPARATOR}`);
    }
  },
});

/** One message of a Phoenix channel: the join reference, the reference, the topic, the event and the payload. */
type PhoenixMessage = readonly [string | null, string | null, string, string, unknown];

/** The protocol of a Phoenix channel: each push gets a reply with its payload. */
const phoenixProtocol = (): EchoProtocol => ({
  answer: (frame, out) => {
    const [joinRef, ref, topic, event, payload] = parse<PhoenixMessage>(frame);
    const text = JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: event === "echo" ? payload : {} }]);
    if (event === "echo") out.reply(text);
    else out.send(text);
  },
});

/** The class `Socket` of `@supabase/phoenix`, a dependency of `@supabase/realtime-js`. */
const load = createRequire(import.meta.url);
export const supabasePhoenix = load(createRequire(load.resolve("@supabase/realtime-js")).resolve("@supabase/phoenix")) as { readonly Socket: typeof PhoenixSocket };

/** This function gives the adapter of a class `Socket` with the API of `phoenix`. */
const phoenixAdapter = (name: string, Socket: typeof PhoenixSocket): EchoAdapter => ({
  package: name,
  via: "websocket",
  carries: "json",
  matched: true,
  json: true,
  open: echoOver(phoenixProtocol, (peer) => {
    const socket = new Socket(`${peer.wsOrigin}/socket`, { transport: WsSocket });
    socket.connect();
    const channel = socket.channel("room", {});
    channel.join();
    return Promise.resolve({
      echo: (value) =>
        new Promise((resolve, reject) => {
          channel
            .push("echo", { value })
            .receive("ok", (reply: { readonly value?: unknown }) => resolve(reply.value))
            .receive("error", reject)
            .receive("timeout", () => reject(new Error("The push has no reply.")));
        }),
      close: () => socket.disconnect(),
    });
  }),
});

/** The kind of a broadcast push of a user in the binary form of the Realtime protocol. */
const USER_PUSH = 3;

/**
 * This function reads a broadcast push of a user in its binary form. The frame has the kind, the lengths of five fields, the
 * encoding, the five fields and the payload. The third field is the topic, and the fourth field is the event.
 */
export function userPush(frame: Buffer): { readonly topic: string; readonly event: string; readonly payload: string } {
  let at = 7;
  const fields = [...frame.subarray(1, 6)].map((length) => frame.toString("utf8", at, (at += length)));
  return { topic: fields[2] ?? "", event: fields[3] ?? "", payload: frame.toString("utf8", at) };
}

/** The protocol of a Realtime channel: the peer gives each broadcast back. */
const realtimeProtocol = (): EchoProtocol => ({
  answer: (frame, out) => {
    if (frame[0] === USER_PUSH) {
      const { topic, event, payload } = userPush(frame);
      out.reply(`[null,null,${JSON.stringify(topic)},"broadcast",{"type":"broadcast","event":${JSON.stringify(event)},"payload":${payload}}]`);
      return;
    }
    const [joinRef, ref, topic] = parse<PhoenixMessage>(frame);
    out.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]));
  },
});

/** A value with the number of its message. A client with no reply to a message uses it to find the value of the echo. */
interface Numbered {
  readonly n: number;
  readonly value?: unknown;
}

/** The waiters of the numbered values. */
interface NumberedEcho {
  /** This function sends `value` with a new number, and waits for the message with that number. */
  echo(value: unknown, send: (message: Numbered) => unknown): Promise<unknown>;
  /** This function takes one message of the peer. */
  take(message: Numbered): void;
}

/** This function makes the waiters of numbered values. */
function numbered(): NumberedEcho {
  const waiters = new Map<number, (value: unknown) => void>();
  let count = 0;
  return {
    echo: (value, send) =>
      new Promise((resolve, reject) => {
        const n = (count += 1);
        waiters.set(n, resolve);
        try {
          void Promise.resolve(send({ n, value })).catch(reject);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      }),
    take: ({ n, value }) => waiters.get(n)?.(value),
  };
}

/** The protocol of Pusher: the handshake, the subscription, and each client event back. */
const pusherProtocol = (): EchoProtocol => ({
  greet: (out) => out.send(JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.1", activity_timeout: 120 }) })),
  answer: (frame, out) => {
    const message = parse<{ readonly event: string; readonly channel?: string; readonly data: { readonly channel?: string } }>(frame);
    if (message.event === "pusher:subscribe") out.send(JSON.stringify({ event: "pusher_internal:subscription_succeeded", channel: message.data.channel, data: "{}" }));
    if (message.event.startsWith("client-")) out.reply(frame.toString("utf8"));
  },
});

/** The protocol `graphql-transport-ws`: one result with the variable `v`, and then the end. */
const graphqlProtocol = (): EchoProtocol => ({
  answer: (frame, out) => {
    const message = parse<{ readonly type: string; readonly id?: string; readonly payload?: { readonly variables?: { readonly v?: unknown } } }>(frame);
    if (message.type === "connection_init") out.send(JSON.stringify({ type: "connection_ack" }));
    if (message.type === "subscribe") out.reply(JSON.stringify({ id: message.id, type: "next", payload: { data: { a: message.payload?.variables?.v } } }));
  },
});

/** One request of JSON-RPC whose parameter has the value. */
interface RpcRequest {
  readonly id: unknown;
  readonly params?: readonly unknown[];
}

/** This function gives the JSON-RPC response with the first parameter of `request`. */
export const rpcEcho = (request: RpcRequest): object => ({ jsonrpc: "2.0", id: request.id, result: request.params?.[0] ?? "0x1" });

/** The protocol JSON-RPC: the result of a call is its first parameter. A batch gives an array with the last response first. */
const rpcProtocol = (): EchoProtocol => ({
  answer: (frame, out) => {
    const message = parse<RpcRequest | readonly RpcRequest[]>(frame);
    out.reply(JSON.stringify(Array.isArray(message) ? (message as readonly RpcRequest[]).map(rpcEcho).reverse() : rpcEcho(message as RpcRequest)));
  },
});

/** The packet `open` of an Engine.IO peer. */
export const ENGINE_OPEN: string = `0${JSON.stringify({ sid: "rig", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`;

/** The protocol of Socket.IO: the open packet, the namespace, and an ack with the argument of the event. */
const socketIoProtocol = (): EchoProtocol => ({
  greet: (out) => out.send(ENGINE_OPEN),
  answer: (frame, out) => {
    const text = frame.toString("utf8");
    if (text.startsWith("40")) out.send(`40${JSON.stringify({ sid: "rig-namespace" })}`);
    const event = /^42(\d+)(\[.*\])$/s.exec(text);
    if (event !== null) out.reply(`43${event[1] ?? ""}${JSON.stringify((JSON.parse(event[2] ?? "[]") as unknown[]).slice(1))}`);
  },
});

/** The functions of the `birpc` peer. */
interface PeerFunctions {
  echo(value: unknown): unknown;
}

/** The adapters of the clients with JSON over a socket. */
export const jsonWsAdapters: readonly EchoAdapter[] = [
  {
    package: "@microsoft/signalr",
    via: "websocket",
    carries: "json",
    matched: true,
    json: true,
    open: echoOver(hubProtocol, async (peer) => {
      // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
      const options = { transport: HttpTransportType.WebSockets, skipNegotiation: true, WebSocket: WsSocket };
      const hub = new HubConnectionBuilder()
        .withUrl(`${peer.origin}/hub`, options as IHttpConnectionOptions)
        .configureLogging(LogLevel.None)
        .build();
      await hub.start();
      return { echo: (value) => hub.invoke("Echo", value), close: () => hub.stop() };
    }),
  },
  phoenixAdapter("@supabase/phoenix", supabasePhoenix.Socket),
  {
    package: "@supabase/realtime-js",
    via: "websocket",
    carries: "json",
    matched: false,
    json: true,
    open: echoOver(realtimeProtocol, async (peer) => {
      const client = new RealtimeClient(`${peer.wsOrigin}/socket`, { params: { apikey: "anon" }, transport: WsSocket as unknown as WebSocketLikeConstructor, logger: () => undefined });
      const channel = client.channel("room");
      const values = numbered();
      channel.on("broadcast", { event: "echo" }, (message) => values.take(message["payload"] as Numbered));
      await new Promise<void>((resolve) => {
        channel.subscribe((status) => {
          if (status === "SUBSCRIBED") resolve();
        });
      });
      return { echo: (value) => values.echo(value, (payload) => channel.send({ type: "broadcast", event: "echo", payload })), close: () => client.disconnect() };
    }),
  },
  {
    package: "birpc",
    via: "memory",
    carries: "json",
    matched: true,
    json: true,
    open: (wire = {}) => {
      const sent: Uint8Array[] = [];
      let toPeer: (text: string) => void = () => undefined;
      let toClient: (text: string) => void = () => undefined;
      const codec = { serialize: (value: unknown): string => JSON.stringify(value), deserialize: (text: string): unknown => JSON.parse(text) as unknown };
      const reply = replyQueue(wire, (text) => queueMicrotask(() => toClient(String(text))));
      const peer = createBirpc<object, PeerFunctions>({ echo: (value) => value }, { ...codec, post: (text: string) => reply(text), on: (run) => (toPeer = run) });
      const client = createBirpc<PeerFunctions, object>(
        {},
        {
          ...codec,
          post: (text: string) => {
            sent.push(Buffer.from(text));
            queueMicrotask(() => toPeer(text));
          },
          on: (run) => (toClient = run),
        },
      );
      return Promise.resolve({
        echo: (value) => client.echo(value),
        sent,
        stop: () => {
          client.$close();
          peer.$close();
          return Promise.resolve();
        },
      });
    },
  },
  {
    package: "ethers",
    via: "websocket",
    carries: "json",
    matched: true,
    json: true,
    open: echoOver(rpcProtocol, (peer) => {
      const socket = new WsSocket(peer.wsOrigin);
      socket.on("error", () => undefined);
      const provider = new WebSocketProvider(() => socket as never, Network.from(1), { staticNetwork: true });
      return Promise.resolve({ echo: async (value) => ((await provider.send("rig_echo", [{ value }])) as { readonly value?: unknown }).value, close: () => provider.destroy() });
    }),
  },
  {
    package: "graphql-ws",
    via: "websocket",
    carries: "json",
    matched: true,
    json: true,
    open: echoOver(graphqlProtocol, (peer) => {
      const client = createGraphqlClient({ url: peer.wsOrigin, webSocketImpl: WsSocket, retryAttempts: 0, lazy: false, onNonLazyError: () => undefined });
      return Promise.resolve({
        echo: (value) =>
          new Promise((resolve, reject) => {
            client.subscribe({ query: "subscription S($v: V) { a(v: $v) }", variables: { v: value } }, { next: (result) => resolve((result.data as { readonly a?: unknown }).a), error: reject, complete: () => undefined });
          }),
        close: () => client.dispose(),
      });
    }),
  },
  phoenixAdapter("phoenix", PhoenixSocket),
  {
    package: "pusher-js",
    via: "websocket",
    carries: "json",
    matched: false,
    json: true,
    open: echoOver(pusherProtocol, async (peer) => {
      const { hostname, port } = new URL(peer.origin);
      const client = new Pusher("rig-key", {
        cluster: "mt1",
        wsHost: hostname,
        wsPort: Number(port),
        forceTLS: false,
        enabledTransports: ["ws"],
        enableStats: false,
        channelAuthorization: { transport: "ajax", endpoint: "", customHandler: (_params, give) => give(null, { auth: "rig-key:rig" }) },
      });
      const channel = client.subscribe("private-room");
      const values = numbered();
      channel.bind("client-echo", (message: Numbered) => values.take(message));
      await new Promise<void>((resolve) => channel.bind("pusher:subscription_succeeded", () => resolve()));
      return { echo: (value) => values.echo(value, (message) => channel.trigger("client-echo", message)), close: () => client.disconnect() };
    }),
  },
  {
    package: "socket.io-client",
    via: "websocket",
    carries: "json",
    matched: true,
    json: true,
    open: echoOver(socketIoProtocol, (peer) => {
      const client = io(peer.origin, { transports: ["websocket"], reconnection: false, forceNew: true });
      return Promise.resolve({ echo: (value) => client.timeout(5_000).emitWithAck("echo", value) as Promise<unknown>, close: () => client.disconnect() });
    }),
  },
  {
    package: "viem",
    via: "websocket",
    carries: "json",
    matched: true,
    json: true,
    open: echoOver(rpcProtocol, (peer) => {
      const client = createViemClient({ transport: viemWebSocket(peer.wsOrigin, { reconnect: false, retryCount: 0, timeout: 4_000 }) });
      return Promise.resolve({
        echo: async (value) => ((await client.request({ method: "rig_echo", params: [{ value }] } as never)) as { readonly value?: unknown }).value,
        close: async () => (await client.transport.getRpcClient()).close(),
      });
    }),
  },
];
