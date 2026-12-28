/**
 * The session targets of the late frame cases of C016 for the clients `ws`, the `WebSocket` of `undici` and
 * `faye-websocket`. Each client gets the scripted socket of `websocket-late-frame.ts` and does its real handshake on it.
 *
 * - `ws` takes the scripted socket through its option `createConnection`.
 * - The `WebSocket` of `undici` takes it through the function `connect` of an `Agent`, its dispatcher.
 * - `faye-websocket` has no option for its socket. The target replaces `net.connect` while the client starts, and puts it back at once.
 *
 * The `WebSocket` of `undici` and `faye-websocket` give no ping event to the application, so they have no inbound case of a ping.
 */
import { createRequire } from "node:module";
import net, { type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { Agent, WebSocket as UndiciWebSocket } from "undici";
import Ws from "ws";
import type { SessionCase, SessionRun, SessionTarget } from "./target.ts";
import { LATE_FRAME_URL, lateFrameCases, runLateFrameCase, type OpenLateFrameClient } from "./websocket-late-frame.ts";

/** The packages and the versions of the targets. Each version is the version that the workspace installs. */
export const WS = { package: "ws", version: "8.23.0" } as const;
export const UNDICI = { package: "undici", version: "8.14.0" } as const;
export const FAYE_WEBSOCKET = { package: "faye-websocket", version: "0.11.4" } as const;

/** The part of the client of `faye-websocket` 0.11.4 that the target uses, from `lib/faye/websocket/api.js`. The package has no types. */
interface FayeClient {
  on(event: "message", listener: (event: { readonly data: unknown }) => void): void;
  on(event: "close" | "error", listener: () => void): void;
  send(data: string): boolean;
}

/** The module `faye-websocket`. */
interface FayeModule {
  readonly Client: new (url: string) => FayeClient;
}

export const faye = createRequire(import.meta.url)("faye-websocket") as FayeModule;

/** This function opens the client of `ws` on the scripted socket. */
const openWs: OpenLateFrameClient = (socket, hooks) => {
  const client = new Ws(LATE_FRAME_URL, { createConnection: () => socket as Socket });
  client.on("message", (data) => {
    const text = String(data);
    hooks.inbound(`message ${text}`);
    client.send(text);
  });
  client.on("ping", () => hooks.inbound("ping"));
  client.on("error", () => {});
  client.on("close", () => hooks.closed());
  return () => client.terminate();
};

/** This function opens the `WebSocket` of `undici` on the scripted socket. */
const openUndici: OpenLateFrameClient = (socket, hooks) => {
  const dispatcher = new Agent({ connect: (_options, callback) => process.nextTick(callback, null, socket as Socket) });
  const client = new UndiciWebSocket(LATE_FRAME_URL, { dispatcher });
  client.addEventListener("message", (event) => {
    const text = String(event.data);
    hooks.inbound(`message ${text}`);
    client.send(text);
  });
  client.addEventListener("error", () => {});
  client.addEventListener("close", () => hooks.closed());
  return () => {
    dispatcher.destroy().catch(() => {});
  };
};

/** The module `node:net` with the function `connect` that the target replaces for one call. */
const netModule = net as unknown as { connect: (...args: unknown[]) => unknown };

/** This function opens the client of `faye-websocket` on the scripted socket. */
const openFaye: OpenLateFrameClient = (socket: Duplex, hooks) => {
  const connect = netModule.connect;
  // The client calls net.connect(options, onConnect) once, in its constructor.
  netModule.connect = (_options: unknown, onConnect?: unknown): Duplex => {
    setImmediate(() => {
      socket.emit("connect");
      if (typeof onConnect === "function") onConnect();
    });
    return socket;
  };
  let client: FayeClient;
  try {
    client = new faye.Client(LATE_FRAME_URL);
  } finally {
    netModule.connect = connect;
  }
  client.on("message", (event) => {
    const text = String(event.data);
    hooks.inbound(`message ${text}`);
    client.send(text);
  });
  client.on("error", () => {});
  client.on("close", () => hooks.closed());
  return () => {};
};

/** This function gives the session target of one client. */
function lateFrameTarget(id: string, pkg: { readonly package: string; readonly version: string }, open: OpenLateFrameClient, pingEvent: boolean): SessionTarget {
  return {
    id,
    ...pkg,
    format: "socket-lifecycle",
    cases: lateFrameCases(pingEvent),
    run: (one: SessionCase): Promise<SessionRun> => runLateFrameCase(open, one),
  };
}

/** The session targets of `ws`, the `WebSocket` of `undici` and `faye-websocket`. */
export const websocketClientTargets: readonly SessionTarget[] = [
  lateFrameTarget("ws/client", WS, openWs, true),
  lateFrameTarget("undici/websocket", UNDICI, openUndici, false),
  lateFrameTarget("faye-websocket/client", FAYE_WEBSOCKET, openFaye, false),
];
