/**
 * The adapter of a client: one interface for each client of a wire format. An adapter opens a session with a peer that
 * gives each value back. Thus one sweep of a class runs on each client, and it has no code of a client.
 *
 * Each wire format has one file of adapters: `adapter-json-ws.ts`, `adapter-text-frames.ts`, `adapter-socket-raw.ts`,
 * `adapter-http.ts`, `adapter-binary.ts` and `adapter-length-prefixed.ts`. `adapters.ts` joins them.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket as WsSocket } from "ws";

/** The values that a client carries: a text, or each JSON value. */
export type Carries = "text" | "json";

/** What the peer does with its replies. */
export interface WireOptions {
  /** This function changes the text of each reply, for example the form of an escape. */
  readonly rewrite?: (text: string) => string;
  /** The peer holds its replies until it has this count. Then it sends them, with the last reply first. */
  readonly hold?: number;
}

/** One open session of a client with a peer that gives each value back. */
export interface EchoSession {
  /** This function sends `value` through the client, and gives the value that comes back to the app. */
  echo(value: unknown): Promise<unknown>;
  /** The bytes that the client sent, one entry for each frame or request. */
  readonly sent: readonly Uint8Array[];
  stop(): Promise<void>;
}

/** One client of the rig, with its echo session. */
export interface EchoAdapter {
  /** The npm name of the package. */
  readonly package: string;
  /** The transport or the call form of the session, for a client with more than one. */
  readonly via: string;
  readonly carries: Carries;
  /** Each reply names its request, so the peer can change the order of the replies. */
  readonly matched: boolean;
  /** The replies are JSON text, so the peer can write a value in each form of the JSON grammar. */
  readonly json: boolean;
  open(wire?: WireOptions): Promise<EchoSession>;
}

/** The outbound half of a peer. */
export interface PeerOutput {
  /** This function sends a message of the protocol. */
  send(text: string | Uint8Array): void;
  /** This function sends a reply with a value. The options of the wire apply to it. */
  reply(text: string | Uint8Array): void;
}

/** This function applies the options `wire` to the replies that go to `send`. */
export function replyQueue(wire: WireOptions, send: (text: string | Uint8Array) => void): (text: string | Uint8Array) => void {
  const { rewrite, hold = 1 } = wire;
  let held: (string | Uint8Array)[] = [];
  return (text) => {
    held.push(typeof text === "string" && rewrite !== undefined ? rewrite(text) : text);
    if (held.length < hold) return;
    const ready = held.reverse();
    held = [];
    for (const one of ready) send(one);
  };
}

/** The protocol of an echo peer: `greet` sends the first messages, and `answer` answers one frame of the client. */
export interface EchoProtocol {
  readonly greet?: (out: PeerOutput) => void;
  readonly answer: (frame: Buffer, out: PeerOutput) => void;
}

/** A started echo peer on WebSocket. */
export interface EchoPeer {
  /** The origin of the peer, with the scheme `http:`. */
  readonly origin: string;
  /** The origin of the peer, with the scheme `ws:`. */
  readonly wsOrigin: string;
  readonly sent: readonly Uint8Array[];
  stop(): Promise<void>;
}

/** The reply of the peer to an HTTP request before the WebSocket. SockJS reads it. */
const SOCKJS_INFO = JSON.stringify({ websocket: true, origins: ["*:*"], cookie_needed: false, entropy: 1 });

/** This function starts an echo peer for `protocol` on a free port. */
export async function startEchoPeer(protocol: () => EchoProtocol, wire: WireOptions = {}): Promise<EchoPeer> {
  const sent: Uint8Array[] = [];
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json", connection: "close" }).end(SOCKJS_INFO);
  });
  const sockets = new WebSocketServer({ server, handleProtocols: (protocols) => [...protocols][0] ?? false });
  sockets.on("connection", (socket: WsSocket) => {
    const { greet, answer } = protocol();
    const send = (text: string | Uint8Array): void => socket.send(text);
    const out: PeerOutput = { send, reply: replyQueue(wire, send) };
    socket.on("error", () => undefined);
    socket.on("message", (data: Buffer) => {
      sent.push(data);
      answer(data, out);
    });
    greet?.(out);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const authority = `127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    origin: `http://${authority}`,
    wsOrigin: `ws://${authority}`,
    sent,
    stop: () =>
      new Promise((resolve) => {
        for (const socket of sockets.clients) socket.terminate();
        sockets.close();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** A queue of the values that a client gives to the app. */
export interface Inbox {
  /** This function takes one value of the client. */
  push(value: unknown): void;
  /** This function gives the next value, in the order of the client. */
  next(): Promise<unknown>;
}

/** This function makes an inbox. */
export function inbox(): Inbox {
  const values: unknown[] = [];
  const waiters: ((value: unknown) => void)[] = [];
  return {
    push: (value) => {
      const waiter = waiters.shift();
      if (waiter === undefined) values.push(value);
      else waiter(value);
    },
    next: () =>
      new Promise((resolve) => {
        if (values.length > 0) resolve(values.shift());
        else waiters.push(resolve);
      }),
  };
}

/** One client that is open: its echo call and its close. */
export interface OpenClient {
  echo(value: unknown): Promise<unknown>;
  close(): unknown;
}

/** This function gives the function `open` of an adapter on an echo peer for `protocol`. `connect` opens the client. */
export const echoOver =
  (protocol: () => EchoProtocol, connect: (peer: EchoPeer) => Promise<OpenClient>): EchoAdapter["open"] =>
  async (wire) => {
    const peer = await startEchoPeer(protocol, wire);
    try {
      const client = await connect(peer);
      return {
        echo: (value) => client.echo(value),
        sent: peer.sent,
        stop: async () => {
          await client.close();
          await peer.stop();
        },
      };
    } catch (error) {
      await peer.stop();
      throw error;
    }
  };
