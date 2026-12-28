/**
 * One server of the fleet: a small Socket.IO server with HTTP long-polling and WebSocket (Engine.IO 4, Socket.IO 5).
 * Each copy holds its sessions in its own memory, as a Socket.IO server with no shared store. Thus a request with the
 * session of a different copy gets the reply 400 and the text "Session ID unknown", as from the real server.
 *
 * A ConfigMap puts this file next to the files of the fault proxy in a pod, and `node` starts it there (`objects.ts`).
 * The local test starts the same file as a process. The file imports only packages of the image of the proxy.
 *
 * The server closes each connection after its reply, so a balancer chooses a server for each request.
 */
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { hostname } from "node:os";
import type { Duplex } from "node:stream";
import { encodeWebSocketFrame, readWebSocketFrame, WEBSOCKET_OPCODES } from "@mark1russell7/rigor-proxy/applier";

/** The character between two packets of one payload of HTTP long-polling. */
const SEPARATOR = "\x1e";

/** The key suffix of the WebSocket handshake (RFC 6455, section 1.3). */
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** The longest wait of one GET request with no packet. The reply then has the packet `noop`. */
const POLL_LIMIT_MS = 10_000;

/** The name of this server: `FLEET_NAME`, or the host name. The host name of a pod is the name of the pod. */
const name = process.env["FLEET_NAME"] ?? hostname();

/** One session. `send` puts one Engine.IO packet on the transport of the session. */
interface Session {
  readonly send: (packet: string) => void;
}

/** One session of HTTP long-polling. `wake` ends the GET request that waits, or is undefined with no such request. */
interface PollingSession extends Session {
  readonly packets: string[];
  wake: (() => void) | undefined;
}

const polling = new Map<string, PollingSession>();

/** This function gives the open packet of a new session. The ping interval is longer than each test. */
const openPacket = (sid: string): string => `0${JSON.stringify({ sid, upgrades: [], pingInterval: 60_000, pingTimeout: 60_000, maxPayload: 1_000_000 })}`;

/**
 * This function answers one packet of a client. A Socket.IO CONNECT gets its CONNECT and the event `server` with the name
 * of this server. Each event `say` gets the event `heard` with its value and the name of this server.
 */
function receive(session: Session, packet: string): void {
  if (packet === "2") session.send("3");
  if (packet.startsWith("40")) {
    session.send(`40${JSON.stringify({ sid: randomUUID() })}`);
    session.send(`42${JSON.stringify(["server", name])}`);
  }
  if (packet.startsWith("42")) {
    const [event, value] = JSON.parse(packet.slice(2)) as [string, unknown];
    if (event === "say") session.send(`42${JSON.stringify(["heard", value, name])}`);
  }
}

/** This function writes one reply, and ends its connection. */
function reply(response: ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(body), connection: "close" }).end(body);
}

/** This function answers a GET request of a session with the packets that wait, or with the next packet. */
function poll(session: PollingSession, response: ServerResponse): void {
  const flush = (): void => {
    clearTimeout(timer);
    session.wake = undefined;
    reply(response, 200, "text/plain; charset=UTF-8", session.packets.splice(0).join(SEPARATOR) || "6");
  };
  const timer = setTimeout(flush, POLL_LIMIT_MS);
  if (session.packets.length > 0) flush();
  else session.wake = flush;
}

/** This function reads the body of a request as text. */
async function bodyOf(request: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts).toString("utf8");
}

/** This function gives the query of a request. */
const queryOf = (request: IncomingMessage): URLSearchParams => new URL(request.url ?? "/", "http://fleet").searchParams;

async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.url === "/healthz") return reply(response, 200, "text/plain", name);
  const sid = queryOf(request).get("sid");
  if (sid === null) {
    const id = randomUUID();
    const packets = [openPacket(id)];
    const session: PollingSession = {
      packets,
      wake: undefined,
      send: (packet) => {
        packets.push(packet);
        session.wake?.();
      },
    };
    polling.set(id, session);
    return poll(session, response);
  }
  const session = polling.get(sid);
  if (session === undefined) return reply(response, 400, "application/json", JSON.stringify({ code: 1, message: "Session ID unknown" }));
  if (request.method === "GET") return poll(session, response);
  const body = await bodyOf(request);
  reply(response, 200, "text/html", "ok");
  for (const packet of body.split(SEPARATOR)) receive(session, packet);
}

/** This function serves one session on a WebSocket connection. Each text frame is one packet. */
function serveWebSocket(request: IncomingMessage, socket: Duplex): void {
  const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"] ?? ""}${WEBSOCKET_GUID}`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const write = (opcode: number, payload: Uint8Array): void => void socket.write(encodeWebSocketFrame({ opcode, payload }));
  const session: Session = { send: (packet) => write(WEBSOCKET_OPCODES.text, Buffer.from(packet)) };
  let rest: Uint8Array = new Uint8Array();
  socket.on("data", (chunk: Buffer) => {
    rest = Buffer.concat([rest, chunk]);
    for (let read = readWebSocketFrame(rest); read !== undefined && read !== null; read = readWebSocketFrame(rest)) {
      rest = rest.subarray(read.length);
      const { opcode, payload } = read.frame;
      if (opcode === WEBSOCKET_OPCODES.text) receive(session, Buffer.from(payload).toString("utf8"));
      if (opcode === WEBSOCKET_OPCODES.ping) write(WEBSOCKET_OPCODES.pong, payload);
      if (opcode === WEBSOCKET_OPCODES.close) {
        write(WEBSOCKET_OPCODES.close, payload);
        socket.end();
      }
    }
  });
  socket.on("error", () => socket.destroy());
  session.send(openPacket(randomUUID()));
}

const server = createServer((request, response) => {
  answer(request, response).catch(() => response.destroy());
});
server.on("upgrade", serveWebSocket);
server.listen(Number(process.env["PORT"] ?? "0"), () => {
  const address = server.address();
  // The local test reads the port from this line.
  process.stdout.write(`${JSON.stringify({ name, port: typeof address === "object" ? address?.port : undefined })}\n`);
});
// The first process of a container has no default action for the signal TERM.
process.on("SIGTERM", () => process.exit(0));
