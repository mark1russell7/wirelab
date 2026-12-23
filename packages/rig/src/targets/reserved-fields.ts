/**
 * The targets of C029: a value from the app fills a protocol field that the spec reserves or forbids. Each case gives
 * one value to a client, and a peer reads the packet that the client sends. A spec checker of the peer marks each MUST
 * rule that the packet breaks. A correct client sends a packet that breaks no rule, or it refuses the value with an
 * error.
 */
import { setTimeout as delay } from "node:timers/promises";
import { connect, type IClientPublishOptions } from "mqtt";
import type { IPublishPacket } from "mqtt-packet";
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

/** The time in milliseconds that the socket.io peer waits for the second CONNECT packet. */
const WINDOW_MS = 3_000;

/** The Topic Alias Maximum that the MQTT peer gives in its CONNACK. */
export const ALIAS_MAXIMUM = 2;

/** The topic of each PUBLISH of the MQTT cases. */
const TOPIC = "c029/t";

/** The fields of a PUBLISH packet that the spec checker reads. */
export type PublishFields = Pick<IPublishPacket, "topic" | "qos" | "dup" | "properties">;

/**
 * This function is the spec checker of a PUBLISH packet of an MQTT 5.0 client. It gives each MUST rule that the packet
 * breaks, in the order of the spec. `aliasMaximum` is the Topic Alias Maximum of the CONNACK of the server.
 */
export function publishBreaks(packet: PublishFields, aliasMaximum: number): string[] {
  const breaks: string[] = [];
  // [MQTT-3.3.1-2] The DUP flag MUST be 0 for all QoS 0 messages.
  if (packet.qos === 0 && packet.dup) breaks.push("MQTT-3.3.1-2");
  // [MQTT-3.3.2-2] The Topic Name in the PUBLISH packet MUST NOT contain wildcard characters.
  if (/[+#]/.test(packet.topic)) breaks.push("MQTT-3.3.2-2");
  const alias = packet.properties?.topicAlias;
  // [MQTT-3.3.2-8] A sender MUST NOT send a Topic Alias of 0.
  if (alias === 0) breaks.push("MQTT-3.3.2-8");
  // [MQTT-3.3.2-9] A client MUST NOT send a Topic Alias above the Topic Alias Maximum of the server.
  if (alias !== undefined && alias > aliasMaximum) breaks.push("MQTT-3.3.2-9");
  // [MQTT-3.3.4-6] A PUBLISH from a client to a server MUST NOT contain a Subscription Identifier.
  if (packet.properties?.subscriptionIdentifier !== undefined) breaks.push("MQTT-3.3.4-6");
  return breaks;
}

/** This function gives the line of a PUBLISH that the peer gets: the topic, the QoS and each rule that it breaks. */
export function publishLine(packet: PublishFields, aliasMaximum: number = ALIAS_MAXIMUM): string {
  const breaks = publishBreaks(packet, aliasMaximum);
  const line = `publish ${packet.topic} qos ${String(packet.qos)}`;
  return breaks.length === 0 ? line : `${line} breaks ${breaks.join(" ")}`;
}

/**
 * This function starts an MQTT 5.0 peer and a client of `mqtt`, and publishes one message to `topic` with `options`. The peer
 * gives a Topic Alias Maximum of `ALIAS_MAXIMUM` and acknowledges each QoS 1 PUBLISH. The function gives the line of
 * each PUBLISH that the peer gets, or `NO_REQUEST`. An error of the publish rejects.
 */
export async function publishLines(options: IClientPublishOptions, topic: string = TOPIC): Promise<string[]> {
  const publishes: IPublishPacket[] = [];
  return withScriptedPeer(
    (connection, packet) => {
      if (packet.cmd === "connect") connection.send({ cmd: "connack", sessionPresent: false, reasonCode: 0, properties: { topicAliasMaximum: ALIAS_MAXIMUM } });
      if (packet.cmd !== "publish") return;
      publishes.push(packet);
      if (packet.qos === 1) connection.send({ cmd: "puback", messageId: packet.messageId ?? 0, reasonCode: 0 });
    },
    async (url) => {
      const client = connect(url, { protocolVersion: 5, reconnectPeriod: 0 });
      try {
        await new Promise<void>((resolve, reject) => {
          client.once("connect", () => resolve());
          client.once("error", reject);
        });
        const error = await new Promise<Error | undefined>((resolve) => {
          client.publish(topic, "c029", options, (failure) => resolve(failure ?? undefined));
        });
        if (error !== undefined) throw error;
        await delay(SETTLE_MS);
        return publishes.length === 0 ? [NO_REQUEST] : publishes.map((one) => publishLine(one));
      } finally {
        client.end(true);
      }
    },
  );
}

/** The fields of the class C029 that a bad case of `mqtt` fills. */
type PublishField = "DUP flag on QoS 0" | "Subscription Identifier in PUBLISH" | "Topic Alias 0" | "wildcard in Topic Name";

/** This function makes one case of the target `mqtt/publish-fields`. A bad case names the field that the app fills. */
function publishCase(options: IClientPublishOptions, field?: PublishField, topic: string = TOPIC): ValueCase {
  const source = field === "wildcard in Topic Name" ? "publish topic" : "publish options";
  const what = `publish(${JSON.stringify(topic)}, "c029", ${JSON.stringify(options)})`;
  return {
    dims: field === undefined ? { source } : { source, field },
    detail: field === undefined ? `${source} | ${what}` : `${source} | ${field} | ${what}`,
    ...(field === undefined ? { control: true } : {}),
    expected: [`publish ${topic} qos ${String(options.qos ?? 0)}`],
    // Each run gives a copy of the options to the client, because `publish()` can change its properties.
    run: () => outcomeOf(() => publishLines(structuredClone(options), topic), LIMIT_MS),
  };
}

/**
 * The target `mqtt/publish-fields`. `publish()` of `mqtt` 5.16.1 copied the options of the app into the PUBLISH. It
 * sent DUP 1 at QoS 0 (F0088), a Subscription Identifier (F0089) and a Topic Alias of 0 (F0084). The release 5.17.0
 * sends none of the 3 fields. The 2 releases send a topic with a wildcard, `+` or `#`, as the Topic Name (F0266). A
 * plain publish and a Topic Alias inside the maximum of the server are the controls.
 */
export const mqttPublishFieldsTarget: ValueTarget = {
  id: "mqtt/publish-fields",
  ...MQTT,
  cases: [
    publishCase({ qos: 0 }),
    publishCase({ qos: 1, properties: { topicAlias: 1 } }),
    publishCase({ qos: 0, dup: true }, "DUP flag on QoS 0"),
    publishCase({ qos: 0, properties: { subscriptionIdentifier: 5 } }, "Subscription Identifier in PUBLISH"),
    publishCase({ qos: 1, properties: { subscriptionIdentifier: 5 } }, "Subscription Identifier in PUBLISH"),
    publishCase({ qos: 0, properties: { topicAlias: 0 } }, "Topic Alias 0"),
    publishCase({ qos: 1, properties: { topicAlias: 0 } }, "Topic Alias 0"),
    publishCase({ qos: 0 }, "wildcard in Topic Name", "c029/+"),
    publishCase({ qos: 1 }, "wildcard in Topic Name", "c029/#"),
  ],
};

/** The private session id that the socket.io peer gives for the recovery of the connection state. */
const PID = "pid-1";

/** The offset of the event of the peer that has an offset. */
const OFFSET = "offset-1";

/** This function gives the lines of the CONNECT packet of a correct client after a reconnect: the pid and the offset. */
export const offsetReference = (offset: string): string[] => [`pid ${JSON.stringify(PID)}`, `offset ${JSON.stringify(offset)}`];

/**
 * This function is the reference parser of the payload of a CONNECT packet of Socket.IO, the text after `40`. It gives
 * the pid and the offset as JSON, or `none` for a field that the payload does not have.
 */
export function connectLines(payload: string): string[] {
  let data: unknown;
  try {
    data = payload === "" ? {} : JSON.parse(payload);
  } catch {
    return [`not json ${payload}`];
  }
  const record: Readonly<Record<string, unknown>> = typeof data === "object" && data !== null ? (data as Readonly<Record<string, unknown>>) : {};
  const field = (name: string): string => (record[name] === undefined ? "none" : JSON.stringify(record[name]));
  return [`pid ${field("pid")}`, `offset ${field("offset")}`];
}

/**
 * This function starts a Socket.IO peer with the recovery of the connection state, and a client of `socket.io-client`.
 * The peer accepts the main namespace with the pid `PID`. It sends an event with the offset `OFFSET`, and then the event
 * `last`. After the client gets the 2 events, the peer cuts the connection. The client connects again. The function
 * gives the pid and the offset of the second CONNECT packet, or `NO_REQUEST` when it does not come in `WINDOW_MS`. An
 * abort of `signal` stops the wait for the 2 events.
 */
export async function reconnectLines(last: readonly unknown[], signal?: AbortSignal): Promise<string[]> {
  let connections = 0;
  const payloads: string[] = [];
  let arrived: () => void = () => undefined;
  const arrival = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const server = new WebSocketServer(peerListen());
  server.on("connection", (socket) => {
    const index = connections++;
    socket.send(OPEN);
    socket.on("message", (data) => {
      const text = String(data);
      // The Engine.IO type 2 is a ping. The Socket.IO packet `40` is a CONNECT of the main namespace.
      if (text === "2") return socket.send("3");
      if (text !== "40" && !text.startsWith("40{")) return;
      socket.send(`40${JSON.stringify({ sid: `rig-main-${String(index)}`, pid: PID })}`);
      if (index === 0) {
        socket.send(`42${JSON.stringify(["news", { n: 1 }, OFFSET])}`);
        socket.send(`42${JSON.stringify(last)}`);
        return;
      }
      payloads.push(text.slice(2));
      arrived();
    });
  });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const client = io(`ws://${peerAddressOf(server).authority}`, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: true,
    reconnectionDelay: 50,
    reconnectionDelayMax: 50,
    randomizationFactor: 0,
  });
  try {
    let count = 0;
    await new Promise<void>((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("The rig: the client did not get the 2 events.")), { once: true });
      client.onAny(() => {
        count += 1;
        if (count === 2) resolve();
      });
    });
    // The client sets its offset after the listeners of the event. The cut comes after that, in a later task.
    await delay(10);
    for (const socket of server.clients) socket.terminate();
    await Promise.race([arrival, delay(WINDOW_MS)]);
    const [second] = payloads;
    return second === undefined ? [NO_REQUEST] : connectLines(second);
  } finally {
    client.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** This function makes one case of the target `socket.io-client/recovery-offset`. A bad case has no offset in `last`. */
function offsetCase(last: readonly unknown[], expectedOffset: string, bad?: "last argument read as offset"): ValueCase {
  const source = "event arguments";
  const what = `the last event is ${JSON.stringify(last)}`;
  return {
    dims: bad === undefined ? { source } : { source, field: bad },
    detail: bad === undefined ? `${source} | ${what}` : `${source} | ${bad} | ${what}`,
    ...(bad === undefined ? { control: true } : {}),
    expected: offsetReference(expectedOffset),
    run: () => outcomeOf((signal) => reconnectLines(last, signal), LIMIT_MS),
  };
}

/**
 * The target `socket.io-client/recovery-offset`. With a pid, `socket.io-client` 4.8.4 takes the last argument of each
 * event as the offset when it is a string. An event with no offset thus changes the offset of the next CONNECT packet
 * (F0066). An event with an object as its last argument, and an event with its own offset, are the controls.
 */
export const socketIoRecoveryOffsetTarget: ValueTarget = {
  id: "socket.io-client/recovery-offset",
  ...SOCKET_IO,
  cases: [
    offsetCase(["ticker", { n: 2 }], OFFSET),
    offsetCase(["news", { n: 2 }, "offset-2"], "offset-2"),
    offsetCase(["ticker", "hello"], OFFSET, "last argument read as offset"),
    offsetCase(["ping"], OFFSET, "last argument read as offset"),
  ],
};

/** Each target of C029. */
export const reservedFieldTargets: readonly ValueTarget[] = [mqttPublishFieldsTarget, socketIoRecoveryOffsetTarget];
