/**
 * A WebSocket server in front of an MQTT broker that has only a TCP port. A client in a page cannot open a TCP
 * connection. The bridge opens one TCP connection to the broker for each WebSocket connection, and it moves the bytes
 * of the two connections with no change. It does not read the MQTT packets.
 */
import { connect } from "node:net";
import { WebSocketServer, type RawData } from "ws";

/** The settings of a bridge. */
export interface BridgeOptions {
  /** The address of the broker. */
  readonly broker: { readonly host: string; readonly port: number };
  /** The port of the WebSocket server on 127.0.0.1. The default 0 gives a free port. */
  readonly port?: number;
}

/** A bridge that runs. */
export interface Bridge {
  /** The URL of the WebSocket server. */
  readonly url: string;
  /** This method closes each connection and the server. */
  close(): Promise<void>;
}

/** The status code of a WebSocket close for a text message. MQTT permits only binary messages [MQTT-6.0.0-1]. */
export const TEXT_REFUSED = 1003;

/** The status code of a WebSocket close when the broker does not accept or does not keep the TCP connection. */
export const BROKER_LOST = 1011;

/** This function gives the address of a broker from a URL, for example `mqtt://127.0.0.1:1883`. */
export function brokerOf(url: string): BridgeOptions["broker"] {
  const { protocol, hostname, port } = new URL(url);
  if (protocol !== "mqtt:" && protocol !== "tcp:") throw new RangeError(`The bridge needs an mqtt URL, not ${url}.`);
  return { host: hostname, port: port === "" ? 1883 : Number(port) };
}

/** This function gives the bytes of a WebSocket message as one part. */
function bytesOf(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}

/** This function starts a bridge. The WebSocket server selects the subprotocol `mqtt`, as MQTT needs [MQTT-6.0.0-4]. */
export async function startBridge(options: BridgeOptions): Promise<Bridge> {
  const server = new WebSocketServer({
    host: "127.0.0.1",
    port: options.port ?? 0,
    handleProtocols: (offered) => (offered.has("mqtt") ? "mqtt" : false),
  });
  server.on("connection", (socket) => {
    const broker = connect(options.broker);
    broker.setNoDelay(true);
    socket.on("message", (data, binary) => {
      if (!binary) {
        socket.close(TEXT_REFUSED, "MQTT needs binary messages");
        return;
      }
      if (broker.destroyed || broker.write(bytesOf(data))) return;
      socket.pause();
      broker.once("drain", () => socket.resume());
    });
    broker.on("data", (chunk) => {
      if (socket.readyState === socket.OPEN) socket.send(chunk);
    });
    // A page that goes away with no DISCONNECT packet is a network failure for the broker.
    socket.on("close", () => broker.destroySoon());
    socket.on("error", () => broker.destroy());
    broker.on("end", () => socket.close(1000));
    broker.on("error", () => socket.close(BROKER_LOST, "the broker closed the connection"));
    broker.on("close", () => socket.close(1000));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The bridge has no port.");
  return {
    url: `ws://127.0.0.1:${String(address.port)}`,
    close: () =>
      new Promise((resolve) => {
        for (const socket of server.clients) socket.terminate();
        server.close(() => resolve());
      }),
  };
}
