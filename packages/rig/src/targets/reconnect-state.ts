/**
 * The targets of C012: the state that a client carries over a reconnect. Each case opens a client on a peer in memory,
 * makes one operation, ends the connection and lets the client connect again. The case gives the operations that the
 * peer gets on the new connection before a mark of the case. No case opens a port.
 */
import { Duplex } from "node:stream";
import { HttpTransportType, HubConnectionBuilder, LogLevel, type IHttpConnectionOptions } from "@microsoft/signalr";
import { MqttClient } from "mqtt";
import mqttPacket from "mqtt-packet";
import { retry, type Subscription } from "rxjs";
import { webSocket } from "rxjs/webSocket";
import { outcomeOf } from "../outcome.ts";
import { NegotiateClient } from "./memory-hub.ts";
import { withMemoryPusher } from "./memory-pusher.ts";
import { MemorySocket, memorySockets } from "./memory-socket.ts";
import type { ValueCase, ValueTarget } from "./target.ts";
import { until } from "./until.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 5_000;

/** The limit in ms of the wait for the mark on the new connection. A reconnect starts a chain of timers. */
const MARK_MS = 3_000;

/** The cell of a case: the values of the dimensions of C012. */
interface Cell {
  readonly operation: "subscribe" | "unsubscribe" | "publish QoS 1/2" | "buffered send";
  readonly phase: "connecting" | "backoff" | "open";
  readonly session?: "session present" | "clean start" | "stateful reconnect fails";
}

/** This function gives the case of `call`. The detail starts with the operation of the cell. */
function reconnectCase(cell: Cell, what: string, control: boolean, expected: readonly string[], call: () => Promise<readonly string[]>): ValueCase {
  return {
    dims: cell.session === undefined ? { operation: cell.operation, phase: cell.phase } : { operation: cell.operation, phase: cell.phase, session: cell.session },
    detail: `${cell.operation} | ${what}`,
    ...(control ? { control: true } : {}),
    expected,
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/** This function gives `words`, or the word `none` for an empty list. */
const orNone = (words: readonly string[]): readonly string[] => (words.length === 0 ? ["none"] : words);

/** The mark of the `rxjs` cases: the app sends it when the new socket is open, so each frame before it is a resend. */
const RX_MARK = "rig end";

/**
 * This function gives a peer of `rxjs` that keeps the frames of each socket. With `failFirst`, the first socket fails
 * before its open, as a refused connection.
 */
function rxjsPeer(failFirst: boolean) {
  const frames = new Map<MemorySocket, string[]>();
  const { Socket, sockets } = memorySockets((socket, data) => frames.set(socket, [...(frames.get(socket) ?? []), JSON.parse(data) as string]));
  class Peer extends Socket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols);
      if (failFirst && sockets.length === 1) this.close();
    }
  }
  /** This function gives the frames of `socket` before the mark. */
  const beforeMark = (socket: MemorySocket): readonly string[] => {
    const all = frames.get(socket) ?? [];
    return orNone(all.slice(0, all.indexOf(RX_MARK)));
  };
  const marked = (socket: MemorySocket): boolean => (frames.get(socket) ?? []).includes(RX_MARK);
  return { Socket: Peer as unknown as typeof WebSocket, sockets, beforeMark, marked };
}

/**
 * This function waits for the open of the socket `index` and sends the mark on the subject. The function gives the
 * frames of that socket before the mark. The subject sends its buffered frames in the open event, so they come before the mark.
 */
async function rxjsFrames(peer: ReturnType<typeof rxjsPeer>, subject: { next(value: string): void }, index: number): Promise<readonly string[]> {
  await until(`the open of the socket ${String(index + 1)}`, () => peer.sockets[index]?.readyState === MemorySocket.OPEN);
  const socket = peer.sockets[index];
  if (socket === undefined) throw new Error(`The socket ${String(index + 1)} does not exist.`);
  subject.next(RX_MARK);
  await until("the mark on the new socket", () => peer.marked(socket), MARK_MS);
  return peer.beforeMark(socket);
}

/** The step of an `rxjs` multiplex case: a switch of streams, or a loss with one or two live streams. */
type MultiplexStep = "switch" | "lose one" | "lose two";

/**
 * This function subscribes to multiplexed streams of a `webSocket` subject of `rxjs`, each with `retry(1)`. In the step
 * "switch", the app unsubscribes `a` and subscribes to `b`. In a step "lose", the peer drops the first socket with the
 * stream `a`, or the streams `a` and `b`, and `retry` subscribes again. The function gives the frames of the second
 * socket.
 */
async function rxjsMultiplex(step: MultiplexStep): Promise<readonly string[]> {
  const peer = rxjsPeer(false);
  const subject = webSocket<string>({ url: "ws://peer.invalid/rx", WebSocketCtor: peer.Socket });
  const stream = (name: string) =>
    subject.multiplex(
      () => `sub ${name}`,
      () => `unsub ${name}`,
      (message) => message === name,
    );
  const names = step === "lose two" ? ["a", "b"] : ["a"];
  const subscriptions: Subscription[] = names.map((name) => stream(name).pipe(retry(1)).subscribe({ error: () => undefined }));
  try {
    await until("the open of the first socket", () => peer.sockets[0]?.readyState === MemorySocket.OPEN);
    if (step !== "switch") peer.sockets[0]?.drop();
    else {
      subscriptions[0]?.unsubscribe();
      subscriptions.push(stream("b").subscribe({ error: () => undefined }));
    }
    return await rxjsFrames(peer, subject, 1);
  } finally {
    for (const one of subscriptions) one.unsubscribe();
  }
}

/**
 * The target `rxjs/websocket-multiplex`. A stream that ended before a new socket is not sent again. After a loss, the
 * first stream of `retry` keeps an observer on the new socket. Then the `unsubMsg` of the second stream also goes to
 * that socket.
 */
export const rxjsMultiplexTarget: ValueTarget = {
  id: "rxjs/websocket-multiplex",
  package: "rxjs",
  version: "7.8.2",
  cases: [
    reconnectCase({ operation: "unsubscribe", phase: "open" }, "unsubscribe a, then subscribe b", true, ["sub b"], () => rxjsMultiplex("switch")),
    reconnectCase({ operation: "unsubscribe", phase: "open" }, "one stream, a connection loss, then retry()", true, ["sub a"], () => rxjsMultiplex("lose one")),
    reconnectCase({ operation: "unsubscribe", phase: "open" }, "two streams, a connection loss, then retry()", false, ["sub a", "sub b"], () =>
      rxjsMultiplex("lose two"),
    ),
  ],
};

/**
 * This function sends `x` on a `webSocket` subject of `rxjs` before its connection, and subscribes with `retry(1)`.
 * With `failFirst`, the first connection try fails. The function gives the frames of the socket that opens.
 */
async function rxjsBuffered(failFirst: boolean): Promise<readonly string[]> {
  const peer = rxjsPeer(failFirst);
  const subject = webSocket<string>({ url: "ws://peer.invalid/rx", WebSocketCtor: peer.Socket });
  subject.next("x");
  const subscription = subject.pipe(retry(1)).subscribe({ error: () => undefined });
  try {
    return await rxjsFrames(peer, subject, failFirst ? 1 : 0);
  } finally {
    subscription.unsubscribe();
  }
}

/**
 * The target `rxjs/websocket-buffer`. The docs of `webSocket` tell that a value before the connection goes out when the
 * connection opens. A failed connection try drops the buffer, so the socket of `retry` does not get the value.
 */
export const rxjsBufferTarget: ValueTarget = {
  id: "rxjs/websocket-buffer",
  package: "rxjs",
  version: "7.8.2",
  cases: [
    reconnectCase({ operation: "buffered send", phase: "connecting" }, "the first attempt opens", true, ["x"], () => rxjsBuffered(false)),
    reconnectCase({ operation: "buffered send", phase: "connecting" }, "the first attempt fails, then retry()", false, ["x"], () => rxjsBuffered(true)),
  ],
};

/** The steps of the app before the loss in a `pusher-js` case. */
type PusherStep = "subscribed" | "unsubscribed" | "unsubscribed while pending";

/** The client event that marks the end of the `pusher-js` cases. */
const PUSHER_MARK = "client-rig-end";

/**
 * This function subscribes a `pusher-js` client to the channel `rig` on sockets in memory and makes the step `step`.
 * Then the peer closes the first socket with the code 4200. The client connects again at once. When the second socket
 * connects, the app sends the mark. The function gives the subscribes and the unsubscribes before the mark.
 */
function pusherResubscribe(step: PusherStep): Promise<readonly string[]> {
  const frames = new Map<MemorySocket, string[]>();
  const peer = (socket: MemorySocket, data: string): void => {
    const message = JSON.parse(data) as { readonly event: string; readonly data?: { readonly channel?: string } };
    frames.set(socket, [...(frames.get(socket) ?? []), `${message.event} ${message.data?.channel ?? ""}`.trim()]);
    if (message.event === "pusher:subscribe" && step !== "unsubscribed while pending") {
      socket.deliver(JSON.stringify({ event: "pusher_internal:subscription_succeeded", channel: "rig", data: "{}" }));
    }
  };
  return withMemoryPusher(peer, async (client, sockets) => {
    const got = (index: number, frame: string): boolean => {
      const socket = sockets[index];
      return socket !== undefined && (frames.get(socket) ?? []).includes(frame);
    };
    await until("the first connection", () => client.connection.state === "connected");
    const channel = client.subscribe("rig");
    if (step === "unsubscribed while pending") await until("the subscribe on the first socket", () => got(0, "pusher:subscribe rig"));
    else await until("the subscription", () => channel.subscribed);
    if (step !== "subscribed") client.unsubscribe("rig");
    if (step === "unsubscribed") await until("the unsubscribe on the first socket", () => got(0, "pusher:unsubscribe rig"));
    // The client binds `subscribeAll()` to the event first, so the mark comes after each subscribe of the reconnect.
    client.connection.bind("connected", () => client.send_event(PUSHER_MARK, {}));
    sockets[0]?.close(4200, "");
    await until("the mark on the second socket", () => got(1, PUSHER_MARK), MARK_MS);
    const second = sockets[1];
    const all = second === undefined ? [] : (frames.get(second) ?? []);
    const words = all.slice(0, all.indexOf(PUSHER_MARK)).filter((frame) => /^pusher:(un)?subscribe /.test(frame));
    return orNone(words.map((frame) => frame.replace("pusher:", "")));
  });
}

/**
 * The target `pusher-js/resubscribe`. A live subscription is subscribed again after a reconnect, and an unsubscribe
 * of a subscribed channel ends it. An unsubscribe of a pending subscription is lost, and the reconnect subscribes again.
 */
export const pusherResubscribeTarget: ValueTarget = {
  id: "pusher-js/resubscribe",
  package: "pusher-js",
  version: "8.6.0",
  cases: [
    reconnectCase({ operation: "subscribe", phase: "open" }, "a live subscription", true, ["subscribe rig"], () => pusherResubscribe("subscribed")),
    reconnectCase({ operation: "unsubscribe", phase: "open" }, "unsubscribe() after the subscription", true, ["none"], () => pusherResubscribe("unsubscribed")),
    reconnectCase({ operation: "unsubscribe", phase: "open" }, "unsubscribe() of a pending subscription", false, ["none"], () => pusherResubscribe("unsubscribed while pending")),
  ],
};

/** The topic of the operations of the `mqtt` cases. */
const TOPIC = "t";

/** The topic of the mark of the `mqtt` cases. The app publishes it in the event `connect` of the new connection. */
const MQTT_MARK = "rig/end";

/** One connection of the broker in memory, with the packets that it got from the client. */
interface BrokerConnection {
  /** The index of the connection, from 0. */
  readonly index: number;
  /** The packets of the client on this connection, in order. */
  readonly packets: readonly mqttPacket.Packet[];
  /** This function sends `packet` to the client after one timer. */
  send(packet: mqttPacket.Packet): void;
  /** This function ends the connection with no DISCONNECT, as a lost connection. */
  drop(): void;
}

/**
 * This function gives a broker of MQTT 5 in memory. Each stream of `streamBuilder` is one connection, and `answer`
 * answers each packet of the client. No byte leaves the process.
 */
function memoryBroker(answer: (connection: BrokerConnection, packet: mqttPacket.Packet) => void) {
  const connections: BrokerConnection[] = [];
  const streamBuilder = (): Duplex => {
    const parser = mqttPacket.parser({ protocolVersion: 5 });
    const stream = new Duplex({
      read: () => undefined,
      write: (chunk: Buffer, _encoding, done) => {
        parser.parse(chunk);
        done();
      },
    });
    const packets: mqttPacket.Packet[] = [];
    const connection: BrokerConnection = {
      index: connections.length,
      packets,
      send: (packet) => {
        setTimeout(() => {
          if (!stream.destroyed) stream.push(mqttPacket.generate(packet, { protocolVersion: 5 }));
        }, 1);
      },
      drop: () => stream.destroy(),
    };
    parser.on("packet", (packet) => {
      packets.push(packet);
      answer(connection, packet);
    });
    connections.push(connection);
    return stream;
  };
  return { connections, streamBuilder };
}

/**
 * This function gives the words of a subscribe, an unsubscribe or a publish of the client. It gives undefined for the
 * mark and for each other packet, for example the PUBREL of a QoS 2 flow.
 */
function packetWords(packet: mqttPacket.Packet): string | undefined {
  if (packet.cmd === "publish") return packet.topic === MQTT_MARK ? undefined : `publish ${packet.topic} qos ${String(packet.qos)} dup ${packet.dup ? "1" : "0"}`;
  if (packet.cmd === "subscribe") return `subscribe ${packet.subscriptions.map((one) => one.topic).join(" ")}`;
  if (packet.cmd === "unsubscribe") return `unsubscribe ${packet.unsubscriptions.join(" ")}`;
  return undefined;
}

/** The step of the app before the loss in an `mqtt` case. */
type MqttStep = "subscribe" | "acknowledged publish" | "unacknowledged publish" | "publish in the backoff";

/** The plan of an `mqtt` case. */
interface MqttPlan {
  readonly step: MqttStep;
  /** The QoS of the publish. */
  readonly qos: 1 | 2;
  /** The flag Clean Start of each CONNECT. */
  readonly clean: boolean;
  /** The flag Session Present of the CONNACK of the second connection. */
  readonly sessionPresent: boolean;
}

/**
 * This function connects an `mqtt` client of MQTT 5 to a broker in memory, makes the step of `plan`, and drops the
 * connection. The client connects again after 20 ms. The function gives the operations of the second connection
 * before the mark.
 */
async function mqttResume(plan: MqttPlan): Promise<readonly string[]> {
  const broker = memoryBroker((connection, packet) => {
    if (packet.cmd === "connect") connection.send({ cmd: "connack", reasonCode: 0, sessionPresent: connection.index > 0 && plan.sessionPresent });
    if (packet.cmd === "subscribe") connection.send({ cmd: "suback", messageId: packet.messageId ?? 0, granted: packet.subscriptions.map(() => 1) });
    // The broker answers each PUBLISH, but not the one of the first connection in the step "unacknowledged publish".
    // The client emits `connect` only after the answer of each resend, so the mark needs the answers.
    const answers = packet.cmd === "publish" && packet.topic === TOPIC && !(connection.index === 0 && plan.step === "unacknowledged publish");
    if (answers && packet.qos === 1) connection.send({ cmd: "puback", messageId: packet.messageId ?? 0, reasonCode: 0 });
    if (answers && packet.qos === 2) connection.send({ cmd: "pubrec", messageId: packet.messageId ?? 0, reasonCode: 0 });
    if (packet.cmd === "pubrel") connection.send({ cmd: "pubcomp", messageId: packet.messageId ?? 0, reasonCode: 0 });
  });
  const client = new MqttClient(broker.streamBuilder, { protocolVersion: 5, clientId: "rig", clean: plan.clean, reconnectPeriod: 20, keepalive: 0 });
  let connects = 0;
  // The client binds the resend of its queue and its subscriptions to the event first, so the mark comes after them.
  client.on("connect", () => {
    connects += 1;
    if (connects === 2) client.publish(MQTT_MARK, "", { qos: 0 });
  });
  client.on("error", () => undefined);
  try {
    await until("the first connection", () => connects === 1);
    let answered = false;
    if (plan.step === "subscribe") client.subscribe(TOPIC, { qos: 1 }, () => (answered = true));
    if (plan.step === "acknowledged publish") client.publish(TOPIC, "rig", { qos: plan.qos }, () => (answered = true));
    if (plan.step === "unacknowledged publish") client.publish(TOPIC, "rig", { qos: plan.qos });
    if (plan.step === "publish in the backoff") client.once("offline", () => client.publish(TOPIC, "rig", { qos: plan.qos }));
    if (plan.step === "subscribe" || plan.step === "acknowledged publish") await until("the answer of the broker", () => answered);
    if (plan.step === "unacknowledged publish") await until("the PUBLISH on the first connection", () => broker.connections[0]?.packets.some((one) => one.cmd === "publish") === true);
    broker.connections[0]?.drop();
    const isMark = (one: mqttPacket.Packet): boolean => one.cmd === "publish" && one.topic === MQTT_MARK;
    await until("the mark on the second connection", () => broker.connections[1]?.packets.some(isMark) === true, MARK_MS);
    const packets = broker.connections[1]?.packets ?? [];
    return orNone(packets.slice(0, packets.findIndex(isMark)).flatMap((one) => packetWords(one) ?? []));
  } finally {
    client.end(true);
  }
}

/**
 * The target `mqtt/resend-flags`. The first send of a PUBLISH has DUP 0. A resend of an unacknowledged PUBLISH in the
 * session has DUP 1 [MQTT-3.3.1-1], but the client sends DUP 0.
 */
export const mqttResendFlagsTarget: ValueTarget = {
  id: "mqtt/resend-flags",
  package: "mqtt",
  version: "5.16.1",
  cases: [
    reconnectCase({ operation: "publish QoS 1/2", phase: "backoff", session: "session present" }, "QoS 1 in the backoff, Session Present 1", true, ["publish t qos 1 dup 0"], () =>
      mqttResume({ step: "publish in the backoff", qos: 1, clean: false, sessionPresent: true }),
    ),
    reconnectCase({ operation: "publish QoS 1/2", phase: "open", session: "session present" }, "QoS 1 with no PUBACK, Session Present 1", false, ["publish t qos 1 dup 1"], () =>
      mqttResume({ step: "unacknowledged publish", qos: 1, clean: false, sessionPresent: true }),
    ),
    reconnectCase({ operation: "publish QoS 1/2", phase: "open", session: "session present" }, "QoS 2 with no PUBREC, Session Present 1", false, ["publish t qos 2 dup 1"], () =>
      mqttResume({ step: "unacknowledged publish", qos: 2, clean: false, sessionPresent: true }),
    ),
  ],
};

/**
 * The target `mqtt/session-state`. A new session has no old PUBLISH [MQTT-3.1.2-4] [MQTT-3.2.2-5]. The client
 * subscribes again in a new session and sends nothing for an acknowledged PUBLISH. It sends an unacknowledged PUBLISH
 * of the old session again.
 */
export const mqttSessionStateTarget: ValueTarget = {
  id: "mqtt/session-state",
  package: "mqtt",
  version: "5.16.1",
  cases: [
    reconnectCase({ operation: "subscribe", phase: "open", session: "clean start" }, "a live subscription, Clean Start 1", true, ["subscribe t"], () =>
      mqttResume({ step: "subscribe", qos: 1, clean: true, sessionPresent: false }),
    ),
    reconnectCase({ operation: "publish QoS 1/2", phase: "open", session: "session present" }, "QoS 1 with its PUBACK, Session Present 1", true, ["none"], () =>
      mqttResume({ step: "acknowledged publish", qos: 1, clean: false, sessionPresent: true }),
    ),
    reconnectCase({ operation: "publish QoS 1/2", phase: "open", session: "clean start" }, "QoS 1 with no PUBACK, Clean Start 1", false, ["none"], () =>
      mqttResume({ step: "unacknowledged publish", qos: 1, clean: true, sessionPresent: false }),
    ),
    reconnectCase({ operation: "publish QoS 1/2", phase: "open", session: "session present" }, "QoS 1 with no PUBACK, Session Present 0", false, ["none"], () =>
      mqttResume({ step: "unacknowledged publish", qos: 1, clean: false, sessionPresent: false }),
    ),
  ],
};

/** This function gives the number of invocations (type 1) of the target `echo` in the frames of a socket. */
const echoCount = (frames: readonly string[] | undefined): number =>
  (frames ?? []).flatMap((frame) => frame.split("\x1e")).filter((message) => message.includes('"type":1') && message.includes('"echo"')).length;

/**
 * This function starts a hub connection with stateful reconnect and automatic reconnect on sockets in memory. The peer
 * drops the first socket, and fails the socket of the stateful reconnect. The automatic reconnect negotiates again,
 * with the stateful reconnect `statefulAgain`. On the new socket, the peer sends one invocation after the first ping,
 * and the app sends one. The function gives the invocations in each direction.
 */
async function hubFailedResume(statefulAgain: boolean): Promise<readonly string[]> {
  const frames = new Map<MemorySocket, string[]>();
  const invocation = `${JSON.stringify({ type: 1, target: "rig", arguments: [] })}\x1e`;
  let delivered: "no" | "sent" | "got" = "no";
  const { Socket, sockets } = memorySockets((socket, data) => {
    frames.set(socket, [...(frames.get(socket) ?? []), data]);
    if (data.includes('"protocol"')) socket.deliver("{}\x1e");
    // The client sends its first ping after it sets up the buffer of the connection, so the invocation comes after that.
    if (sockets[2] === socket && data.includes('"type":6') && delivered === "no") {
      delivered = "sent";
      socket.deliver(invocation);
    }
  });
  class Resume extends Socket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols);
      // The second socket is the stateful reconnect. It fails before its open.
      if (sockets.length === 2) this.close();
      // The socket starts the handler of the client before this listener, so the client has the invocation at this time.
      if (sockets.length === 3) {
        this.addEventListener("message", (event) => {
          if ((event as { readonly data: string }).data === invocation) delivered = "got";
        });
      }
    }
  }
  // `HttpConnection` reads the option `WebSocket`, but the types of 11.0.0 do not declare it.
  const options = { transport: HttpTransportType.WebSockets, WebSocket: Resume, httpClient: new NegotiateClient([true, statefulAgain]) };
  const connection = new HubConnectionBuilder()
    .withUrl("http://peer.invalid/hub", options as IHttpConnectionOptions)
    .withStatefulReconnect()
    .withAutomaticReconnect([0])
    .configureLogging(LogLevel.None)
    .build();
  let received = 0;
  let reconnected = false;
  connection.on("rig", () => (received += 1));
  connection.onreconnected(() => (reconnected = true));
  try {
    await connection.start();
    sockets[0]?.drop();
    await until("the automatic reconnect", () => reconnected, MARK_MS);
    const third = sockets[2];
    if (third === undefined) throw new Error("The automatic reconnect opened no third socket.");
    await until("the invocation on the third socket", () => delivered === "got");
    let closed = false;
    third.addEventListener("close", () => (closed = true));
    await connection.send("echo");
    // The close event of the socket comes after each frame that the client sent before `stop()`.
    await connection.stop();
    await until("the close of the third socket", () => closed);
    return [`invocations to the server ${String(echoCount(frames.get(third)))}`, `invocations to the client ${String(received)}`];
  } finally {
    await connection.stop();
  }
}

/**
 * The target `@microsoft/signalr/failed-resume`. After a failed stateful reconnect, the automatic reconnect connects.
 * The old message buffer stays in its reconnect mode when the new connection has no stateful reconnect. Then the client
 * keeps each send and drops each received message.
 */
export const hubFailedResumeTarget: ValueTarget = {
  id: "@microsoft/signalr/failed-resume",
  package: "@microsoft/signalr",
  version: "11.0.0",
  cases: [
    reconnectCase(
      { operation: "buffered send", phase: "open", session: "stateful reconnect fails" },
      "the new connection has stateful reconnect",
      true,
      ["invocations to the server 1", "invocations to the client 1"],
      () => hubFailedResume(true),
    ),
    reconnectCase(
      { operation: "buffered send", phase: "open", session: "stateful reconnect fails" },
      "the new connection has no stateful reconnect",
      false,
      ["invocations to the server 1", "invocations to the client 1"],
      () => hubFailedResume(false),
    ),
  ],
};

/** The targets of C012, in the order of the report. */
export const reconnectStateTargets: readonly ValueTarget[] = [
  rxjsMultiplexTarget,
  rxjsBufferTarget,
  pusherResubscribeTarget,
  mqttResendFlagsTarget,
  mqttSessionStateTarget,
  hubFailedResumeTarget,
];
