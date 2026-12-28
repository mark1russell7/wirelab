/**
 * The adapters of the clients whose messages are text frames with a header or a type character: STOMP, Engine.IO and
 * SockJS. The peer gives the body of each message back.
 */
import { createRequire } from "node:module";
import { Client as StompClient } from "@stomp/stompjs";
import { NodeWebSocket, Socket as EngineSocket, type TransportCtor } from "engine.io-client";
import { WebSocket as WsSocket } from "ws";
import { echoOver, inbox, type EchoAdapter, type EchoProtocol } from "./adapter.ts";
import { ENGINE_OPEN } from "./adapter-json-ws.ts";

/** This function gives the value of the header `name` of a STOMP frame. */
const stompHeader = (text: string, name: string): string => new RegExp(`\\n${name}:(.*)\\n`).exec(text)?.[1] ?? "";

/** The protocol of STOMP 1.2: each SEND goes back as a MESSAGE of the subscription. */
const stompProtocol = (): EchoProtocol => {
  let subscription = "";
  let count = 0;
  return {
    answer: (frame, out) => {
      const text = frame.toString("utf8");
      if (text.startsWith("CONNECT")) out.send("CONNECTED\nversion:1.2\nheart-beat:0,0\n\n\0");
      if (text.startsWith("SUBSCRIBE")) {
        subscription = stompHeader(text, "id");
        out.send(`RECEIPT\nreceipt-id:${stompHeader(text, "receipt")}\n\n\0`);
      }
      if (text.startsWith("DISCONNECT")) out.send(`RECEIPT\nreceipt-id:${stompHeader(text, "receipt")}\n\n\0`);
      if (text.startsWith("SEND")) {
        const note = stompHeader(text, "note");
        out.reply(`MESSAGE\nsubscription:${subscription}\nmessage-id:${String((count += 1))}\ndestination:/rig\n${note === "" ? "" : `note:${note}\n`}\n${text.slice(text.indexOf("\n\n") + 2, -1)}\0`);
      }
    },
  };
};

/** The protocol of Engine.IO 4: each message packet goes back. */
const engineProtocol = (): EchoProtocol => ({
  greet: (out) => out.send(ENGINE_OPEN),
  answer: (frame, out) => {
    if (frame[0] === 0x34) out.reply(frame.toString("utf8"));
  },
});

/** The protocol of SockJS: each array of messages goes back in an array frame. */
const sockjsProtocol = (): EchoProtocol => ({
  greet: (out) => out.send("o"),
  answer: (frame, out) => out.reply(`a${JSON.stringify(JSON.parse(frame.toString("utf8")))}`),
});

/** The part of the API of `sockjs-client` that the adapter uses. The package has no types. */
interface SockJsClient {
  onopen: unknown;
  onmessage: unknown;
  send(data: unknown): void;
  close(): void;
}

/** The class of `sockjs-client`. */
export const SockJS = createRequire(import.meta.url)("sockjs-client") as new (url: string, protocols: undefined, options: object) => SockJsClient;

/** The adapters of the clients with text frames. */
export const textFrameAdapters: readonly EchoAdapter[] = [
  {
    package: "@stomp/stompjs",
    via: "websocket",
    carries: "text",
    matched: false,
    json: false,
    open: echoOver(stompProtocol, async (peer) => {
      const client = new StompClient({ webSocketFactory: () => new WsSocket(peer.wsOrigin, ["v12.stomp"]), reconnectDelay: 0, heartbeatIncoming: 0, heartbeatOutgoing: 0 });
      const values = inbox();
      await new Promise<void>((resolve) => {
        client.onConnect = () => {
          client.watchForReceipt("rig-ready", () => resolve());
          client.subscribe("/rig", (message) => values.push(message.body), { receipt: "rig-ready" });
        };
        client.activate();
      });
      return {
        echo: (value) => {
          client.publish({ destination: "/rig", body: value as string });
          return values.next();
        },
        close: () => client.deactivate(),
      };
    }),
  },
  {
    package: "engine.io-client",
    via: "websocket",
    carries: "text",
    matched: false,
    json: false,
    open: echoOver(engineProtocol, async (peer) => {
      const client = new EngineSocket(peer.origin, { transports: [NodeWebSocket as unknown as TransportCtor] });
      const values = inbox();
      client.on("message", (value: unknown) => values.push(value));
      client.on("error", () => undefined);
      await new Promise<void>((resolve) => client.on("open", () => resolve()));
      return {
        echo: (value) => {
          client.send(value as string);
          return values.next();
        },
        close: () => client.close(),
      };
    }),
  },
  {
    package: "sockjs-client",
    via: "websocket",
    carries: "text",
    matched: false,
    json: true,
    open: echoOver(sockjsProtocol, async (peer) => {
      const client = new SockJS(`${peer.origin}/sock`, undefined, { transports: ["websocket"] });
      const values = inbox();
      client.onmessage = (event: { readonly data: unknown }) => values.push(event.data);
      await new Promise<void>((resolve) => (client.onopen = () => resolve()));
      return {
        echo: (value) => {
          client.send(value);
          return values.next();
        },
        close: () => client.close(),
      };
    }),
  },
];
