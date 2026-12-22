/**
 * The targets of C030: the client exceeds or miscounts a limit that the peer announced. Each case gives a client one
 * limit of a peer and one call. The peer measures each packet that the client sends. A correct client keeps each
 * limit, or its call gives an error. A decode limit of the client accepts each packet that the peer can send.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { Socket as EngineSocket } from "engine.io-client";
import { connect, type IClientPublishOptions, type MqttClient } from "mqtt";
import mqttPacket from "mqtt-packet";
import { io } from "socket.io-client";
import { WebSocketServer } from "ws";
import { outcomeOf } from "../outcome.ts";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { MQTT, withScriptedPeer } from "./mqtt.ts";
import { NO_REQUEST } from "./raw-fields.ts";
import { OPEN, SOCKET_IO } from "./socket-io.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The time in milliseconds that a peer waits for the packets of a client after the last call. */
const SETTLE_MS = 300;

/** The time in milliseconds that a peer waits for the messages of a client or for an event of a client. */
const WINDOW_MS = 3_000;

/** The topic of each PUBLISH of the MQTT cases. */
const TOPIC = "c030/t";

/** The start of the topic of each SUBSCRIBE of the MQTT cases. */
const SUBSCRIBE_TOPIC = "c030/s";

/** The Maximum Packet Size that the MQTT peer gives in its CONNACK. */
export const PACKET_MAXIMUM = 64;

/** The Receive Maximum that the MQTT peer gives in its CONNACK. */
export const RECEIVE_MAXIMUM = 2;

/** The limits that the MQTT peer gives in its CONNACK. A case sets one limit. */
export interface ConnackLimits {
  readonly maximumPacketSize?: number;
  readonly receiveMaximum?: number;
  readonly maximumQoS?: number;
  readonly retainAvailable?: boolean;
}

/** The fields of a packet that the spec checker reads. The parser of `mqtt-packet` gives `length`, the remaining length. */
export interface LimitFields {
  readonly cmd: string;
  readonly qos?: number;
  readonly retain?: boolean;
  readonly topic?: string;
  readonly length?: number;
}

/** This function gives the size in bytes of an MQTT packet with the remaining length `length`. */
export function packetSize(length: number): number {
  // The fixed header has 1 byte of type and flags, and the remaining length in 1 to 4 bytes of 7 bits each.
  let bytes = 1;
  for (let rest = length; rest >= 128; rest = Math.floor(rest / 128)) bytes += 1;
  return 1 + bytes + length;
}

/**
 * This function is the spec checker of a PUBLISH or a SUBSCRIBE of an MQTT 5.0 client. It gives each MUST rule that
 * the packet breaks against `limits`, the CONNACK of the server, in the order of the spec.
 */
export function limitBreaks(packet: LimitFields, limits: ConnackLimits): string[] {
  const breaks: string[] = [];
  const publish = packet.cmd === "publish";
  // [MQTT-3.2.2-11] A client MUST NOT send a PUBLISH at a QoS above the Maximum QoS of the server.
  if (publish && limits.maximumQoS !== undefined && (packet.qos ?? 0) > limits.maximumQoS) breaks.push("MQTT-3.2.2-11");
  // [MQTT-3.2.2-14] After Retain Available 0, a client MUST NOT send a PUBLISH with RETAIN 1.
  if (publish && limits.retainAvailable === false && packet.retain === true) breaks.push("MQTT-3.2.2-14");
  // [MQTT-3.2.2-15] A client MUST NOT send a packet above the Maximum Packet Size of the server.
  if (limits.maximumPacketSize !== undefined && packetSize(packet.length ?? 0) > limits.maximumPacketSize) breaks.push("MQTT-3.2.2-15");
  return breaks;
}

/** This function gives the line of a PUBLISH or a SUBSCRIBE that the peer gets, with each rule that it breaks. */
export function limitLine(packet: LimitFields, limits: ConnackLimits): string {
  const name = packet.cmd === "publish" ? `publish ${packet.topic ?? ""} qos ${String(packet.qos ?? 0)}` : packet.cmd;
  const breaks = limitBreaks(packet, limits);
  return breaks.length === 0 ? name : `${name} breaks ${breaks.join(" ")}`;
}

/**
 * This function gives the lines of the QoS 1 publishes that the peer gets: their count, and the peak count of them
 * with no PUBACK.
 */
export function inFlightLines(total: number, peak: number, receiveMaximum: number): string[] {
  // [MQTT-3.3.4-7] A client MUST NOT have more QoS 1 and QoS 2 publishes with no ack than the Receive Maximum.
  const line = `in flight ${String(peak)}`;
  return [`publish ${String(total)} qos 1`, peak > receiveMaximum ? `${line} breaks MQTT-3.3.4-7` : line];
}

/** This function gives the size in bytes of `packet` as an MQTT 5.0 client writes it. */
const sizeOf = (packet: mqttPacket.Packet): number => mqttPacket.generate(packet, { protocolVersion: 5 }).length;

/** This function gives a payload that makes a PUBLISH of `size` bytes, at QoS 0 on `TOPIC` with no properties. */
export function payloadOfSize(size: number): string {
  const empty = sizeOf({ cmd: "publish", topic: TOPIC, payload: "", qos: 0, dup: false, retain: false });
  return "x".repeat(size - empty);
}

/** This function gives a topic that makes a SUBSCRIBE of `size` bytes, with one topic at QoS 0 and no properties. */
export function topicOfSize(size: number): string {
  const base = sizeOf({ cmd: "subscribe", messageId: 1, subscriptions: [{ topic: SUBSCRIBE_TOPIC, qos: 0 }] });
  return `${SUBSCRIBE_TOPIC}${"s".repeat(size - base)}`;
}

/** This function gives the callback of an mqtt call as a promise of its error. */
const settled = (start: (callback: (error?: Error | null) => void) => void): Promise<Error | undefined> =>
  new Promise((resolve) => start((error) => resolve(error ?? undefined)));

/** This function connects `client` and waits for the CONNACK. */
const opened = (client: MqttClient): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    client.once("connect", () => resolve());
    client.once("error", reject);
  });

/**
 * This function starts an MQTT 5.0 peer with `limits` in its CONNACK, and a client of `mqtt`. Then `act` makes one call.
 * The peer acknowledges each PUBLISH and each SUBSCRIBE. The function gives the line of each of them, or `NO_REQUEST`.
 * An error of the call rejects.
 */
export async function limitLines(limits: ConnackLimits, act: (client: MqttClient) => Promise<Error | undefined>): Promise<string[]> {
  const lines: string[] = [];
  return withScriptedPeer(
    (connection, packet) => {
      if (packet.cmd === "connect") connection.send({ cmd: "connack", sessionPresent: false, reasonCode: 0, properties: { ...limits } });
      if (packet.cmd === "publish") {
        lines.push(limitLine(packet, limits));
        const messageId = packet.messageId ?? 0;
        if (packet.qos === 1) connection.send({ cmd: "puback", messageId, reasonCode: 0 });
        if (packet.qos === 2) connection.send({ cmd: "pubrec", messageId, reasonCode: 0 });
      }
      if (packet.cmd === "pubrel") connection.send({ cmd: "pubcomp", messageId: packet.messageId ?? 0, reasonCode: 0 });
      if (packet.cmd === "subscribe") {
        lines.push(limitLine(packet, limits));
        connection.send({ cmd: "suback", messageId: packet.messageId ?? 0, granted: packet.subscriptions.map(() => 0) });
      }
    },
    async (url) => {
      const client = connect(url, { protocolVersion: 5, reconnectPeriod: 0 });
      try {
        await opened(client);
        const error = await act(client);
        if (error !== undefined) throw error;
        await delay(SETTLE_MS);
        return lines.length === 0 ? [NO_REQUEST] : [...lines];
      } finally {
        client.end(true);
      }
    },
  );
}

/**
 * This function starts an MQTT 5.0 peer with a Receive Maximum of `RECEIVE_MAXIMUM`, and a client of `mqtt`. The client
 * publishes `count` messages at QoS 1 at once. The peer holds each PUBACK until no PUBLISH comes for `SETTLE_MS`. After
 * that, it acknowledges each PUBLISH at once. The function gives the lines of `inFlightLines`.
 */
export async function inFlightRun(count: number): Promise<string[]> {
  const held: number[] = [];
  let released = false;
  let peak = 0;
  let total = 0;
  let release: ReturnType<typeof setTimeout> | undefined;
  return withScriptedPeer(
    (connection, packet) => {
      if (packet.cmd === "connect") connection.send({ cmd: "connack", sessionPresent: false, reasonCode: 0, properties: { receiveMaximum: RECEIVE_MAXIMUM } });
      if (packet.cmd !== "publish") return;
      total += 1;
      const messageId = packet.messageId ?? 0;
      if (released) return connection.send({ cmd: "puback", messageId, reasonCode: 0 });
      held.push(messageId);
      peak = Math.max(peak, held.length);
      clearTimeout(release);
      release = setTimeout(() => {
        released = true;
        for (const one of held.splice(0)) connection.send({ cmd: "puback", messageId: one, reasonCode: 0 });
      }, SETTLE_MS);
    },
    async (url) => {
      const client = connect(url, { protocolVersion: 5, reconnectPeriod: 0 });
      try {
        await opened(client);
        const calls = Array.from({ length: count }, (_, index) => settled((callback) => client.publish(TOPIC, `m${String(index)}`, { qos: 1 }, callback)));
        const error = (await Promise.all(calls)).find((one) => one !== undefined);
        if (error !== undefined) throw error;
        await delay(SETTLE_MS);
        return inFlightLines(total, peak, RECEIVE_MAXIMUM);
      } finally {
        clearTimeout(release);
        client.end(true);
      }
    },
  );
}

/** The limits of the class C030 that the cases examine. */
type LimitName = "maximum packet size" | "receive maximum" | "maximum QoS" | "retain available" | "max payload with base64" | "attachment count";

/** The values of the class C030 that the cases give: a count against the limit, or a flag. */
type LimitValue = "0" | "1" | "limit" | "limit + 1";

/** The fields of one case of C030. A bad case goes past the limit. */
interface LimitCase {
  readonly limit: LimitName;
  readonly value: LimitValue;
  readonly what: string;
  readonly bad: boolean;
  readonly expected: readonly string[];
  readonly run: () => Promise<string[]>;
}

/** This function makes one case of C030. Its detail starts with the limit and the value, the cell of the case. */
function limitCase(one: LimitCase): ValueCase {
  return {
    dims: { limit: one.limit, value: one.value },
    detail: `${one.limit} | ${one.value} | ${one.what}`,
    ...(one.bad ? {} : { control: true }),
    expected: one.expected,
    run: () => outcomeOf(one.run, LIMIT_MS),
  };
}

/** This function gives the run of a case that publishes `payload` with `options` to a peer with `limits`. */
const publishRun =
  (limits: ConnackLimits, payload: string, options: IClientPublishOptions) => (): Promise<string[]> =>
    limitLines(limits, (client) => settled((callback) => client.publish(TOPIC, payload, options, callback)));

/** This function gives the run of a case that subscribes to `topic` on a peer with `limits`. */
const subscribeRun =
  (limits: ConnackLimits, topic: string) => (): Promise<string[]> =>
    limitLines(limits, (client) => settled((callback) => client.subscribe(topic, { qos: 0 }, callback)));

/** The line of a PUBLISH at QoS `qos` that keeps each limit. */
const publishOk = (qos: number): string => `publish ${TOPIC} qos ${String(qos)}`;

/** The Maximum Packet Size of the peer of the size cases. */
const SIZE_LIMIT: ConnackLimits = { maximumPacketSize: PACKET_MAXIMUM };

/**
 * The target `mqtt/connack-limits`. `mqtt` 5.17.0 sends a SUBSCRIBE above the Maximum Packet Size (F0083). It sends
 * more QoS 1 publishes than the Receive Maximum (F0082). The release refuses 3 publishes that 5.16.1 sent. The first is a
 * PUBLISH above the Maximum Packet Size. The other two are QoS 2 above a Maximum QoS of 1 (F0118), and RETAIN 1 after
 * Retain Available 0 (F0119).
 */
export const mqttConnackLimitsTarget: ValueTarget = {
  id: "mqtt/connack-limits",
  ...MQTT,
  cases: [
    limitCase({
      limit: "maximum packet size",
      value: "limit",
      what: `a PUBLISH of ${String(PACKET_MAXIMUM)} bytes, Maximum Packet Size ${String(PACKET_MAXIMUM)}`,
      bad: false,
      expected: [publishOk(0)],
      run: publishRun(SIZE_LIMIT, payloadOfSize(PACKET_MAXIMUM), { qos: 0 }),
    }),
    limitCase({
      limit: "maximum packet size",
      value: "limit + 1",
      what: `a PUBLISH of ${String(PACKET_MAXIMUM + 1)} bytes, Maximum Packet Size ${String(PACKET_MAXIMUM)}`,
      bad: true,
      expected: [],
      run: publishRun(SIZE_LIMIT, payloadOfSize(PACKET_MAXIMUM + 1), { qos: 0 }),
    }),
    limitCase({
      limit: "maximum packet size",
      value: "limit",
      what: `a SUBSCRIBE of ${String(PACKET_MAXIMUM)} bytes, Maximum Packet Size ${String(PACKET_MAXIMUM)}`,
      bad: false,
      expected: ["subscribe"],
      run: subscribeRun(SIZE_LIMIT, topicOfSize(PACKET_MAXIMUM)),
    }),
    limitCase({
      limit: "maximum packet size",
      value: "limit + 1",
      what: `a SUBSCRIBE of ${String(PACKET_MAXIMUM + 1)} bytes, Maximum Packet Size ${String(PACKET_MAXIMUM)}`,
      bad: true,
      expected: [],
      run: subscribeRun(SIZE_LIMIT, topicOfSize(PACKET_MAXIMUM + 1)),
    }),
    limitCase({
      limit: "receive maximum",
      value: "limit",
      what: `${String(RECEIVE_MAXIMUM)} QoS 1 publishes at once, Receive Maximum ${String(RECEIVE_MAXIMUM)}`,
      bad: false,
      expected: inFlightLines(RECEIVE_MAXIMUM, RECEIVE_MAXIMUM, RECEIVE_MAXIMUM),
      run: () => inFlightRun(RECEIVE_MAXIMUM),
    }),
    limitCase({
      limit: "receive maximum",
      value: "limit + 1",
      what: `${String(RECEIVE_MAXIMUM + 1)} QoS 1 publishes at once, Receive Maximum ${String(RECEIVE_MAXIMUM)}`,
      bad: true,
      // A correct client holds the last PUBLISH until a PUBACK comes, and then sends it.
      expected: inFlightLines(RECEIVE_MAXIMUM + 1, RECEIVE_MAXIMUM, RECEIVE_MAXIMUM),
      run: () => inFlightRun(RECEIVE_MAXIMUM + 1),
    }),
    limitCase({
      limit: "maximum QoS",
      value: "limit",
      what: "a publish at QoS 1, Maximum QoS 1",
      bad: false,
      expected: [publishOk(1)],
      run: publishRun({ maximumQoS: 1 }, "c030", { qos: 1 }),
    }),
    limitCase({
      limit: "maximum QoS",
      value: "limit + 1",
      what: "a publish at QoS 2, Maximum QoS 1",
      bad: true,
      expected: [],
      run: publishRun({ maximumQoS: 1 }, "c030", { qos: 2 }),
    }),
    limitCase({
      limit: "retain available",
      value: "0",
      what: "a publish with retain false, Retain Available 0",
      bad: false,
      expected: [publishOk(0)],
      run: publishRun({ retainAvailable: false }, "c030", { qos: 0, retain: false }),
    }),
    limitCase({
      limit: "retain available",
      value: "1",
      what: "a publish with retain true, Retain Available 0",
      bad: true,
      expected: [],
      run: publishRun({ retainAvailable: false }, "c030", { qos: 0, retain: true }),
    }),
  ],
};

/** The separator of the packets of one payload of the HTTP long-polling transport of Engine.IO 4. */
const SEPARATOR = "\x1e";

/** The size in bytes of each binary message of the Engine.IO cases. */
export const BINARY_BYTES = 300;

/** This function gives the size in bytes of a payload of 2 binary messages of `bytes` bytes each, in base64. */
export const batchBytes = (bytes: number): number => 2 * (1 + 4 * Math.ceil(bytes / 3)) + SEPARATOR.length;

/** This function gives the line of one packet of a payload: a message, a binary message, or no line for a control packet. */
export function payloadPacketLine(packet: string): string | undefined {
  if (packet.startsWith("b")) return `binary ${String(Buffer.from(packet.slice(1), "base64").length)} bytes`;
  if (packet.startsWith("4")) return `message ${packet.slice(1)}`;
  return undefined;
}

/** This function gives the line of the posts of a client: each post within `maxPayload`, or the largest post past it. */
export function postLine(posts: readonly number[], maxPayload: number): string {
  const largest = Math.max(0, ...posts);
  return largest > maxPayload ? `post of ${String(largest)} bytes breaks maxPayload ${String(maxPayload)}` : "each post within maxPayload";
}

/**
 * This function starts an Engine.IO 4 peer on HTTP long-polling, with `maxPayload` in its OPEN packet, and a client of
 * `engine.io-client`. Before the session opens, the client sends 2 binary messages of `BINARY_BYTES` bytes. Thus its
 * first flush has the 2 messages. The function gives a line for each message and the line of the posts.
 */
export async function payloadLines(maxPayload: number): Promise<string[]> {
  const lines: string[] = [];
  const posts: number[] = [];
  const polls = new Set<ServerResponse>();
  let arrived: () => void = () => undefined;
  const arrival = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const sid = new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get("sid");
    if (sid === null) {
      response.end(`0${JSON.stringify({ sid: "rig", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload })}`);
      return;
    }
    if (request.method !== "POST") {
      // The peer holds each poll until the end of the case, because it sends no packet.
      polls.add(response);
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      posts.push(body.length);
      for (const packet of String(body).split(SEPARATOR)) {
        const line = payloadPacketLine(packet);
        if (line !== undefined) lines.push(line);
      }
      if (lines.length >= 2) arrived();
      response.end("ok");
    });
  });
  const listen = peerListen();
  await new Promise<void>((resolve) => server.listen(listen.port, listen.host, () => resolve()));
  const socket = new EngineSocket(`http://${peerAddressOf(server).authority}`, { transports: ["polling"] });
  // The 2 messages wait in the write buffer of the client until the session opens.
  socket.send(Buffer.alloc(BINARY_BYTES, 1));
  socket.send(Buffer.alloc(BINARY_BYTES, 2));
  try {
    await Promise.race([arrival, delay(WINDOW_MS)]);
    await delay(SETTLE_MS);
    return lines.length === 0 ? [NO_REQUEST] : [...lines, postLine(posts, maxPayload)];
  } finally {
    socket.close();
    for (const poll of polls) poll.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** The lines of a correct client of the Engine.IO cases: the 2 binary messages, and no post past the limit. */
const payloadOk: readonly string[] = [`binary ${String(BINARY_BYTES)} bytes`, `binary ${String(BINARY_BYTES)} bytes`, "each post within maxPayload"];

/**
 * The target `engine.io-client/max-payload`. `engine.io-client` 6.6.8 counts each byte of a binary message as 1.33
 * bytes of base64. Base64 gives 4 bytes for each 3 bytes. Thus a batch of 2 messages of 300 bytes goes 1 byte past a
 * maxPayload of 802 (F0024).
 */
export const engineIoMaxPayloadTarget: ValueTarget = {
  id: "engine.io-client/max-payload",
  package: "engine.io-client",
  version: "6.6.8",
  cases: [
    limitCase({
      limit: "max payload with base64",
      value: "limit",
      what: `2 binary messages of ${String(BINARY_BYTES)} bytes, a batch of ${String(batchBytes(BINARY_BYTES))} bytes, maxPayload ${String(batchBytes(BINARY_BYTES))}`,
      bad: false,
      expected: payloadOk,
      run: () => payloadLines(batchBytes(BINARY_BYTES)),
    }),
    limitCase({
      limit: "max payload with base64",
      value: "limit + 1",
      what: `2 binary messages of ${String(BINARY_BYTES)} bytes, a batch of ${String(batchBytes(BINARY_BYTES))} bytes, maxPayload ${String(batchBytes(BINARY_BYTES) - 1)}`,
      bad: true,
      // A correct client sends the 2 messages in 2 posts.
      expected: payloadOk,
      run: () => payloadLines(batchBytes(BINARY_BYTES) - 1),
    }),
  ],
};

/** The count of attachments that the decoder of `socket.io-parser` accepts by default. */
export const ATTACHMENT_LIMIT = 10;

/** This function tells if `value` is binary data, as the decoder of Socket.IO gives it. */
const isBinary = (value: unknown): boolean => value instanceof ArrayBuffer || ArrayBuffer.isView(value);

/**
 * This function starts a Socket.IO peer and a client of `socket.io-client`. The peer accepts the main namespace. Then
 * it sends the event `files` with `count` binary attachments. The function gives the line of the event, or the close
 * of the client.
 */
export async function attachmentLines(count: number): Promise<string[]> {
  const lines: string[] = [];
  const server = new WebSocketServer(peerListen());
  server.on("connection", (socket) => {
    socket.send(OPEN);
    socket.on("message", (data) => {
      const text = String(data);
      // The Engine.IO type 2 is a ping. The Socket.IO packet `40` is a CONNECT of the main namespace.
      if (text === "2") return socket.send("3");
      if (text !== "40" && !text.startsWith("40{")) return;
      socket.send(`40${JSON.stringify({ sid: "rig-main" })}`);
      // A BINARY_EVENT has the type 5, the count of attachments and a placeholder for each attachment.
      const placeholders = Array.from({ length: count }, (_, num) => ({ _placeholder: true, num }));
      socket.send(`45${String(count)}-${JSON.stringify(["files", ...placeholders])}`);
      for (let num = 0; num < count; num += 1) socket.send(Buffer.from([num]));
    });
  });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const client = io(`ws://${peerAddressOf(server).authority}`, { transports: ["websocket"], forceNew: true, reconnection: false });
  try {
    const event = new Promise<void>((resolve) => {
      client.on("files", (...args: unknown[]) => {
        lines.push(`event files buffers ${String(args.filter(isBinary).length)}`);
        resolve();
      });
      client.io.on("close", (reason) => {
        lines.push(`close ${reason}`);
        resolve();
      });
    });
    await Promise.race([event, delay(WINDOW_MS)]);
    await delay(SETTLE_MS);
    return lines.length === 0 ? ["no event"] : [...lines];
  } finally {
    client.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * The target `socket.io-client/attachments`. The Manager of `socket.io-client` 4.8.4 makes its decoder with no options.
 * The decoder accepts 10 attachments, but a server sends more. An event with 11 attachments closes the client (F0067).
 */
export const socketIoAttachmentsTarget: ValueTarget = {
  id: "socket.io-client/attachments",
  ...SOCKET_IO,
  cases: [
    limitCase({
      limit: "attachment count",
      value: "limit",
      what: `an event with ${String(ATTACHMENT_LIMIT)} binary attachments`,
      bad: false,
      expected: [`event files buffers ${String(ATTACHMENT_LIMIT)}`],
      run: () => attachmentLines(ATTACHMENT_LIMIT),
    }),
    limitCase({
      limit: "attachment count",
      value: "limit + 1",
      what: `an event with ${String(ATTACHMENT_LIMIT + 1)} binary attachments`,
      bad: true,
      expected: [`event files buffers ${String(ATTACHMENT_LIMIT + 1)}`],
      run: () => attachmentLines(ATTACHMENT_LIMIT + 1),
    }),
  ],
};

/** Each target of C030. */
export const announcedLimitTargets: readonly ValueTarget[] = [mqttConnackLimitsTarget, engineIoMaxPayloadTarget, socketIoAttachmentsTarget];
