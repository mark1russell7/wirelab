/**
 * The targets of C047. One client gives different results on 2 transports or code paths for the same call.
 * Each case makes one call on one path, and a peer records what it gets. The expected values are the result of the
 * reference path. A correct client gives that result on each path.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { RealtimeClient } from "@supabase/realtime-js";
import { connect, type MqttClient } from "mqtt";
import type { Packet } from "mqtt-packet";
import { LongPoll, Socket } from "phoenix";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { outcomeOf } from "../outcome.ts";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { grpcJsMessageEncodingTarget } from "./compressed-messages.ts";
import { MQTT, withScriptedPeer } from "./mqtt.ts";
import { REALTIME_JS } from "./realtime-js.ts";
import type { ValueCase, ValueTarget } from "./target.ts";
import { tick, until } from "./until.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The time in milliseconds that a case waits for a late packet after the last expected packet. */
const SETTLE_MS = 300;

/** The limit in milliseconds of the wait for one packet of a client. */
const REPLY_MS = 3_000;

/** The data of a case: a value of the dimension `data` of C047. */
type Data = "binary payload" | "topic alias" | "custom serializer";

/** The two paths of a case: a value of the dimension `pair` of C047. */
type Pair = "websocket vs http" | "QoS 0/1 vs QoS 2" | "websocket vs long poll fallback";

/** The fields of one case of C047. A bad case takes the other path of the pair, and its control the reference path. */
interface PathCase {
  readonly data: Data;
  readonly pair: Pair;
  readonly what: string;
  readonly bad: boolean;
  readonly expected: readonly string[];
  readonly run: () => Promise<readonly string[]>;
}

/** This function makes one case of C047. Its detail starts with the data and the pair, the cell of the case. */
function pathCase(one: PathCase): ValueCase {
  return {
    dims: { data: one.data, pair: one.pair },
    detail: `${one.data} | ${one.pair} | ${one.what}`,
    ...(one.bad ? {} : { control: true }),
    expected: one.expected,
    run: () => outcomeOf(one.run, LIMIT_MS),
  };
}

/** This function gives the body of `request` as bytes. */
export const bodyOf = (request: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });

/** This function starts `server` on the route of the peer. It gives the authority of its URLs, for example `127.0.0.1:9200`. */
export async function listen(server: Server): Promise<string> {
  const { host, port } = peerListen();
  await new Promise<void>((resolve) => server.listen(port, host, () => resolve()));
  return peerAddressOf(server).authority;
}

/** This function ends each connection of `server` at once, and then closes it. */
export async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

/** The event of the broadcasts of the Realtime cases. */
const BLOB_EVENT = "blob";

/** The bytes of the payload of each Realtime case. */
const BLOB_BYTES = [1, 2, 3] as const;

/** The kind of a user broadcast push of the serializer of `@supabase/realtime-js`: a broadcast from the client. */
const USER_BROADCAST_PUSH = 3;

/** This function gives the line of one broadcast at the Realtime peer. The line has the event and the payload. */
export function broadcastLine(event: string, binary: boolean, payload: Uint8Array): string {
  return binary ? `broadcast ${event}: bytes ${Buffer.from(payload).toString("hex")}` : `broadcast ${event}: json ${Buffer.from(payload).toString("utf8")}`;
}

/**
 * This function reads a binary frame of the client of Realtime. A user broadcast push has a header of 7 bytes: the
 * kind, 5 lengths and the encoding. The join ref, the ref, the topic, the event and the metadata follow. The payload
 * is the rest. The encoding 0 tells binary, and 1 tells JSON.
 */
export function pushFrameLine(frame: Uint8Array): string {
  const byte = (index: number): number => frame[index] ?? 0;
  if (byte(0) !== USER_BROADCAST_PUSH) return `frame of kind ${String(byte(0))}`;
  const eventStart = 7 + byte(1) + byte(2) + byte(3);
  const event = Buffer.from(frame.subarray(eventStart, eventStart + byte(4))).toString("utf8");
  return broadcastLine(event, byte(6) === 0, frame.subarray(eventStart + byte(4) + byte(5)));
}

/** One text message of the JSON format of Phoenix 2.0.0. It has the join ref, the ref, the topic, the event and the payload. */
type PhoenixMessage = readonly [string | null, string | null, string, string, unknown];

/** The two paths of a Realtime broadcast. `socket`: `send()` on a joined channel. `http`: `httpSend()`. */
export type BroadcastPath = "socket" | "http";

/**
 * This function starts a Realtime peer and a client of `@supabase/realtime-js`. The client sends one broadcast with
 * `payload` on the path `path`. The peer answers each join and each heartbeat on the socket, and accepts each
 * broadcast on HTTP. The function gives the line of each broadcast that the peer gets.
 */
export async function broadcastLines(path: BroadcastPath, payload: ArrayBuffer | Uint8Array): Promise<string[]> {
  const lines: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void bodyOf(request).then((body) => {
      const event = decodeURIComponent(request.url?.split("?")[0]?.split("/").pop() ?? "");
      lines.push(broadcastLine(event, request.headers["content-type"] === "application/octet-stream", body));
      response.statusCode = 202;
      response.end();
    });
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket: WebSocket) => {
    socket.on("message", (data: RawData, isBinary: boolean) => {
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (isBinary) {
        lines.push(pushFrameLine(bytes));
        return;
      }
      const [joinRef, ref, topic, event] = JSON.parse(bytes.toString("utf8")) as PhoenixMessage;
      if (event === "phx_join" || event === "heartbeat") socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]));
    });
  });
  const authority = await listen(server);
  const client = new RealtimeClient(`ws://${authority}/realtime/v1`, { params: { apikey: "anon" }, logger: () => undefined });
  try {
    const channel = client.channel("room");
    if (path === "http") await channel.httpSend(BLOB_EVENT, payload);
    else {
      await new Promise<void>((resolve, reject) => {
        channel.subscribe((status, error) => {
          if (status === "SUBSCRIBED") resolve();
          else reject(error ?? new Error(`The channel did not join: ${status}.`));
        });
      });
      await channel.send({ type: "broadcast", event: BLOB_EVENT, payload });
    }
    await until("the broadcast at the peer", () => lines.length === 1, REPLY_MS);
    await tick(SETTLE_MS);
    return [...lines];
  } finally {
    // A client with no connection can keep its disconnect open, so the wait for it has a limit.
    await Promise.race([client.disconnect(), tick(SETTLE_MS)]);
    for (const socket of sockets.clients) socket.terminate();
    await new Promise((resolve) => sockets.close(resolve));
    await closeServer(server);
  }
}

/** The line of a correct client for each Realtime case: the peer gets the bytes of the payload. */
const blobOk: readonly string[] = [broadcastLine(BLOB_EVENT, true, Uint8Array.from(BLOB_BYTES))];

/** The payloads of the Realtime cases. Each call makes a new value, so no case changes the value of another case. */
const arrayBufferBlob = (): ArrayBuffer => {
  const buffer = new ArrayBuffer(BLOB_BYTES.length);
  new Uint8Array(buffer).set(BLOB_BYTES);
  return buffer;
};
const uint8Blob = (): Uint8Array => Uint8Array.from(BLOB_BYTES);
const bufferBlob = (): Uint8Array => Buffer.from(BLOB_BYTES);

/**
 * The target `realtime-js/broadcast-transports`. `httpSend()` sends each `ArrayBuffer` and each view of one as bytes.
 * On the socket, the serializer of `@supabase/realtime-js` sends only an `ArrayBuffer` as bytes. It sends a
 * `Uint8Array` or a `Buffer` as JSON (F0021).
 */
export const realtimeBroadcastTarget: ValueTarget = {
  id: "realtime-js/broadcast-transports",
  ...REALTIME_JS,
  cases: [
    pathCase({
      data: "binary payload",
      pair: "websocket vs http",
      what: "an ArrayBuffer with send() on a joined channel",
      bad: false,
      expected: blobOk,
      run: () => broadcastLines("socket", arrayBufferBlob()),
    }),
    pathCase({
      data: "binary payload",
      pair: "websocket vs http",
      what: "a Uint8Array with httpSend()",
      bad: false,
      expected: blobOk,
      run: () => broadcastLines("http", uint8Blob()),
    }),
    pathCase({
      data: "binary payload",
      pair: "websocket vs http",
      what: "a Uint8Array with send() on a joined channel",
      bad: true,
      expected: blobOk,
      run: () => broadcastLines("socket", uint8Blob()),
    }),
    pathCase({
      data: "binary payload",
      pair: "websocket vs http",
      what: "a Buffer with send() on a joined channel",
      bad: true,
      expected: blobOk,
      run: () => broadcastLines("socket", bufferBlob()),
    }),
  ],
};

/** The topic of the PUBLISH that sets the Topic Alias in the MQTT cases. */
const ALIAS_TOPIC = "c047/alias";

/** The Topic Alias of the MQTT cases. */
const ALIAS = 1;

/** The QoS levels of MQTT. */
export type Qos = 0 | 1 | 2;

/** This function gives the line of one message that the app gets from the client of `mqtt`. */
export const messageLine = (topic: string, payload: string): string => `message ${JSON.stringify(topic)} ${payload}`;

/** This function gives a PUBLISH of the peer at `qos` with the Topic Alias. An empty `topic` uses the alias. */
const aliasPublish = (messageId: number, topic: string, payload: string, qos: Qos): Packet => ({
  cmd: "publish",
  topic,
  payload,
  qos,
  dup: false,
  retain: false,
  ...(qos > 0 ? { messageId } : {}),
  properties: { topicAlias: ALIAS },
});

/** This function waits for the CONNACK of `client`. */
const opened = (client: MqttClient): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    client.once("connect", () => resolve());
    client.once("error", reject);
  });

/**
 * This function starts an MQTT 5.0 peer and a client of `mqtt`. The client has a Topic Alias Maximum of 10. After the
 * CONNACK, the peer sends 2 PUBLISH packets at `qos`. The first has the topic and sets the Topic Alias. The second has an empty
 * topic and the alias. The peer answers each PUBREC with a PUBREL. The function gives each message that the app gets.
 */
export async function aliasLines(qos: Qos): Promise<string[]> {
  const got: string[] = [];
  return withScriptedPeer(
    (connection, packet) => {
      if (packet.cmd === "connect") {
        connection.send({ cmd: "connack", sessionPresent: false, reasonCode: 0 });
        connection.send(aliasPublish(1, ALIAS_TOPIC, "first", qos));
        connection.send(aliasPublish(2, "", "second", qos));
      }
      if (packet.cmd === "pubrec") connection.send({ cmd: "pubrel", messageId: packet.messageId ?? 0 });
    },
    async (url) => {
      const client = connect(url, { protocolVersion: 5, reconnectPeriod: 0, properties: { topicAliasMaximum: 10 } });
      client.on("message", (topic: string, payload: Buffer) => got.push(messageLine(topic, payload.toString("utf8"))));
      try {
        await opened(client);
        await until("the 2 messages", () => got.length === 2, REPLY_MS);
        await tick(SETTLE_MS);
        return [...got];
      } finally {
        client.end(true);
      }
    },
  );
}

/** The lines of a correct client of the MQTT cases: each message with the topic of the alias. */
const aliasOk: readonly string[] = [messageLine(ALIAS_TOPIC, "first"), messageLine(ALIAS_TOPIC, "second")];

/**
 * The target `mqtt/topic-alias-qos`. MQTT 5.0 tells a receiver to use the topic of the alias. At QoS 0 and 1,
 * `mqtt` emits the message with that topic. At QoS 2 it stores the packet, and the PUBREL handler emits it. The handler
 * of 5.16.1 emitted the empty topic of the stored packet (F0114). The release 5.17.0 stores the topic of the alias.
 */
export const mqttTopicAliasTarget: ValueTarget = {
  id: "mqtt/topic-alias-qos",
  ...MQTT,
  cases: [
    pathCase({
      data: "topic alias",
      pair: "QoS 0/1 vs QoS 2",
      what: "Topic Alias 1, then an empty topic with the alias, at QoS 0",
      bad: false,
      expected: aliasOk,
      run: () => aliasLines(0),
    }),
    pathCase({
      data: "topic alias",
      pair: "QoS 0/1 vs QoS 2",
      what: "Topic Alias 1, then an empty topic with the alias, at QoS 1",
      bad: false,
      expected: aliasOk,
      run: () => aliasLines(1),
    }),
    pathCase({
      data: "topic alias",
      pair: "QoS 0/1 vs QoS 2",
      what: "Topic Alias 1, then an empty topic with the alias, at QoS 2",
      bad: true,
      expected: aliasOk,
      run: () => aliasLines(2),
    }),
  ],
};

/** The package and the version of the `phoenix` targets. The version is the version that the workspace installs. */
export const PHOENIX_JS = { package: "phoenix", version: "1.8.17" } as const;

/** The topic of the channel of the Phoenix cases. */
const ROOM = "room:c047";

/** The token of the LongPoll session of the Phoenix peer. */
const SESSION_TOKEN = "c047";

/**
 * The limit in milliseconds of the wait for the open LongPoll session. This limit is longer than the fallback time of
 * the WebSocket cases. Thus the fallback timer also opens the session in time.
 */
const OPEN_MS = 6_000;

/** The key in the session storage that tells `phoenix` to use LongPoll at once. */
export const FALLBACK_KEY = "phx:fallback:LongPoll";

/** One message of a Phoenix socket, as the socket gives it to an encoder. */
export interface SocketMessage {
  readonly join_ref?: string | null;
  readonly ref?: string | null;
  readonly topic: string;
  readonly event: string;
  readonly payload: unknown;
}

/** The custom encoder of the Phoenix cases. It writes an object with short keys, not the array of the default serializer. */
export function customEncode(message: object, callback: (encoded: string) => void): void {
  const { join_ref, ref, topic, event, payload } = message as SocketMessage;
  callback(JSON.stringify({ j: join_ref ?? null, r: ref ?? null, t: topic, e: event, p: payload }));
}

/** The custom decoder of the Phoenix cases. It reads the objects of `customEncode`. */
export function customDecode(text: string, callback: (decoded: SocketMessage) => void): void {
  const value = JSON.parse(text) as { readonly j: string | null; readonly r: string | null; readonly t: string; readonly e: string; readonly p: unknown };
  callback({ join_ref: value.j, ref: value.r, topic: value.t, event: value.e, payload: value.p });
}

/**
 * This function gives the line of one message that the LongPoll peer gets in a POST. The default serializer of
 * `phoenix` writes an array of 5 items. The custom encoder writes an object.
 */
export function postLine(text: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "post that is not JSON";
  }
  if (Array.isArray(value) && value.length === 5) return `post ${String(value[3])} ${String(value[2])} in the default form`;
  if (typeof value === "object" && value !== null && "e" in value && "t" in value) return `post ${String(value.e)} ${String(value.t)} in the custom form`;
  return "post in an unknown form";
}

/** This function gives a session storage in memory with the items of `items`. */
const sessionOf = (items: Readonly<Record<string, string>>): object => {
  const store = new Map(Object.entries(items));
  return {
    getItem: (key: string): string | null => store.get(key) ?? null,
    setItem: (key: string, value: string): void => void store.set(key, value),
    removeItem: (key: string): void => void store.delete(key),
  };
};

/**
 * The three ways to LongPoll in the Phoenix cases. `long poll`: the app gives the transport LongPoll. `refused`: the
 * peer refuses the WebSocket upgrade, and the socket falls back. `remembered`: the session tells the socket to fall back at once.
 */
export type LongPollPath = "long poll" | "refused" | "remembered";

/**
 * This function starts a LongPoll peer and a socket of `phoenix` with `customEncode` and `customDecode`. The socket
 * gets to LongPoll on the path `path`. When it is open, the app joins a channel. The peer opens each session and
 * holds each later poll. The function gives the line of each message in a POST.
 */
export async function longPollLines(path: LongPollPath): Promise<string[]> {
  const posts: string[] = [];
  let sessions = 0;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void bodyOf(request).then((body) => {
      response.setHeader("Content-Type", "application/json");
      if (request.method === "POST") {
        posts.push(...body.toString("utf8").split("\n").filter((line) => line !== "").map(postLine));
        response.end(JSON.stringify({ status: 200 }));
      } else if (new URL(request.url ?? "/", "http://peer.invalid").searchParams.get("token") !== SESSION_TOKEN) {
        // A poll with no token of the peer opens a session. Each later poll waits for a message, so the peer holds it.
        sessions += 1;
        response.end(JSON.stringify({ status: 410, token: SESSION_TOKEN }));
      }
    });
  });
  server.on("upgrade", (_request: IncomingMessage, socket: Duplex) => {
    socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  });
  const authority = await listen(server);
  const options =
    path === "long poll"
      ? { transport: LongPoll, encode: customEncode, decode: customDecode }
      : {
          transport: WebSocket,
          longPollFallbackMs: 2_500,
          sessionStorage: sessionOf(path === "remembered" ? { [FALLBACK_KEY]: "true" } : {}),
          encode: customEncode,
          decode: customDecode,
        };
  const socket = new Socket(`ws://${authority}/socket`, options);
  try {
    socket.connect();
    await until("the open LongPoll session", () => socket.isConnected() && sessions > 0, OPEN_MS);
    socket.channel(ROOM).join();
    await until("the join at the peer", () => posts.length === 1, REPLY_MS);
    await tick(SETTLE_MS);
    return [...posts];
  } finally {
    socket.disconnect();
    await closeServer(server);
  }
}

/** The line of a correct socket of the Phoenix cases. The join has the form of a socket that starts with LongPoll. */
const longPollOk: readonly string[] = [`post phx_join ${ROOM} in the default form`];

/**
 * The target `phoenix/long-poll-serializer`. A socket that the app makes with LongPoll ignores a custom encoder. A
 * WebSocket socket of `phoenix` 1.8.17 that falls back to LongPoll keeps the custom encoder (F0207). The issue of
 * F0207 leaves the intended serializer to the maintainers. Thus the reference is the socket with LongPoll from the start.
 */
export const phoenixLongPollTarget: ValueTarget = {
  id: "phoenix/long-poll-serializer",
  ...PHOENIX_JS,
  cases: [
    pathCase({
      data: "custom serializer",
      pair: "websocket vs long poll fallback",
      what: "a socket with the transport LongPoll and a custom encoder",
      bad: false,
      expected: longPollOk,
      run: () => longPollLines("long poll"),
    }),
    pathCase({
      data: "custom serializer",
      pair: "websocket vs long poll fallback",
      what: "a WebSocket socket with a custom encoder that falls back after the peer refuses the upgrade",
      bad: true,
      expected: longPollOk,
      run: () => longPollLines("refused"),
    }),
    pathCase({
      data: "custom serializer",
      pair: "websocket vs long poll fallback",
      what: "a WebSocket socket with a custom encoder whose session remembers the fallback",
      bad: true,
      expected: longPollOk,
      run: () => longPollLines("remembered"),
    }),
  ],
};

/** Each target of C047, in the order of the report. */
export const transportPathTargets: readonly ValueTarget[] = [realtimeBroadcastTarget, mqttTopicAliasTarget, phoenixLongPollTarget, grpcJsMessageEncodingTarget];
