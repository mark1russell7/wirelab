/**
 * The adapters of the clients of a socket with no message format of their own: the WebSocket classes, `rxjs` and
 * `mqtt`. The peer gives each text frame back, and the MQTT peer gives each PUBLISH back.
 */
import { createRequire } from "node:module";
import { connect as mqttConnect } from "mqtt";
import mqttPacket from "mqtt-packet";
import PartySocket from "partysocket/ws";
import { webSocket } from "rxjs/webSocket";
import { WebSocket as UndiciWebSocket } from "undici";
import { WebSocket as WsSocket } from "ws";
import { echoOver, inbox, type EchoAdapter, type EchoProtocol } from "./adapter.ts";

/** The protocol of a raw socket: each text frame goes back. */
const rawProtocol = (): EchoProtocol => ({ answer: (frame, out) => out.reply(frame.toString("utf8")) });

/** The part of the WebSocket API that a raw client uses. */
export interface RawSocket {
  onopen: unknown;
  onmessage: unknown;
  onclose: unknown;
  onerror: unknown;
  readonly readyState: number;
  send(data: unknown): void;
  close(): void;
  addEventListener(name: string, listener: unknown): void;
  removeEventListener(name: string, listener: unknown): void;
}

const load = createRequire(import.meta.url);
const faye = load("faye-websocket") as { readonly Client: new (url: string) => RawSocket };
const websocketNode = load("websocket") as { readonly w3cwebsocket: new (url: string) => RawSocket };

/** The constructor of each client with the WebSocket API, by the name of its package. */
export const rawSockets: Readonly<Record<string, (url: string) => RawSocket>> = {
  "faye-websocket": (url) => new faye.Client(url),
  partysocket: (url) => new PartySocket(url, [], { WebSocket: WsSocket, maxRetries: 0 }) as unknown as RawSocket,
  undici: (url) => new UndiciWebSocket(url) as unknown as RawSocket,
  websocket: (url) => new websocketNode.w3cwebsocket(url),
  ws: (url) => new WsSocket(url) as unknown as RawSocket,
};

/** This function gives the adapter of a client with the WebSocket API. */
const rawAdapter = (name: string, make: (url: string) => RawSocket): EchoAdapter => ({
  package: name,
  via: "websocket",
  carries: "text",
  matched: false,
  json: false,
  open: echoOver(rawProtocol, async (peer) => {
    const socket = make(peer.wsOrigin);
    const values = inbox();
    socket.onmessage = (event: { readonly data: unknown }) => values.push(event.data);
    socket.onerror = () => undefined;
    await new Promise<void>((resolve) => (socket.onopen = () => resolve()));
    return {
      echo: (value) => {
        socket.send(value);
        return values.next();
      },
      close: () => socket.close(),
    };
  }),
});

/** The protocol of MQTT 3.1.1: the handshake, the subscription, and each PUBLISH back. */
const mqttProtocol = (): EchoProtocol => {
  const parser = mqttPacket.parser();
  let packets: mqttPacket.Packet[] = [];
  parser.on("packet", (packet) => packets.push(packet));
  return {
    answer: (frame, out) => {
      parser.parse(frame);
      const ready = packets;
      packets = [];
      for (const packet of ready) {
        if (packet.cmd === "connect") out.send(mqttPacket.generate({ cmd: "connack", returnCode: 0, sessionPresent: false }));
        if (packet.cmd === "subscribe") out.send(mqttPacket.generate({ cmd: "suback", messageId: packet.messageId ?? 0, granted: [0] }));
        if (packet.cmd === "publish") out.reply(mqttPacket.generate({ cmd: "publish", topic: packet.topic, payload: packet.payload, qos: 0, dup: false, retain: false }));
      }
    },
  };
};

/** The adapters of the clients of a socket with no message format of their own. */
export const socketRawAdapters: readonly EchoAdapter[] = [
  ...Object.entries(rawSockets).map(([name, make]) => rawAdapter(name, make)),
  {
    package: "mqtt",
    via: "websocket",
    carries: "text",
    matched: false,
    json: false,
    open: echoOver(mqttProtocol, async (peer) => {
      const client = mqttConnect(peer.wsOrigin, { reconnectPeriod: 0 });
      const values = inbox();
      client.on("error", () => undefined);
      client.on("message", (_topic, payload) => values.push(payload.toString("utf8")));
      await new Promise<void>((resolve) => client.on("connect", () => resolve()));
      await client.subscribeAsync("rig/echo");
      return {
        echo: async (value) => {
          await client.publishAsync("rig/echo", value as string);
          return values.next();
        },
        close: () => client.endAsync(true),
      };
    }),
  },
  {
    package: "rxjs",
    via: "websocket",
    carries: "json",
    matched: false,
    json: true,
    open: echoOver(rawProtocol, (peer) => {
      const subject = webSocket<unknown>({ url: peer.wsOrigin, WebSocketCtor: WsSocket as unknown as typeof WebSocket });
      const values = inbox();
      const subscription = subject.subscribe({ next: (value) => values.push(value), error: () => undefined });
      return Promise.resolve({
        echo: (value) => {
          subject.next(value);
          return values.next();
        },
        close: () => subscription.unsubscribe(),
      });
    }),
  },
];
