/**
 * The session target of the client of the package `websocket` (WebSocket-Node). The client gets the scripted socket of
 * `websocket-late-frame.ts` through the agent of its request, and does its real handshake on it.
 */
import { Agent } from "node:http";
import websocket from "websocket";
import type { SessionCase, SessionRun, SessionTarget } from "./target.ts";
import { LATE_FRAME_URL, lateFrameCases, runLateFrameCase, type OpenLateFrameClient } from "./websocket-late-frame.ts";

export { DELIVERIES, lateFrameOf, serverFrame, type Delivery } from "./websocket-late-frame.ts";

/** The package and the version of the target. The version is the version that the workspace installs. */
export const WEBSOCKET_NODE = { package: "websocket", version: "1.0.35" } as const;

/** The cases of the target. The connection has the event ping. */
export const WEBSOCKET_NODE_CASES: readonly SessionCase[] = lateFrameCases(true);

/** This function opens the client of `websocket` on the scripted socket. */
const openWebsocketNode: OpenLateFrameClient = (socket, hooks) => {
  const client = new websocket.client();
  client.on("connect", (opened) => {
    opened.on("message", (message) => {
      const text = message.type === "utf8" ? message.utf8Data : "binary";
      hooks.inbound(`message ${text}`);
      opened.sendUTF(text);
    });
    opened.on("ping", () => hooks.inbound("ping"));
    opened.on("error", () => {});
    opened.on("close", () => hooks.closed());
  });
  client.on("connectFailed", () => hooks.closed());
  // The connection of the request is the scripted socket. The request takes no option createConnection of its own.
  const agent = Object.assign(new Agent(), { createConnection: () => socket });
  client.connect(LATE_FRAME_URL, undefined, undefined, undefined, { agent });
  // The case destroys the scripted socket at its end, and the connection closes with it.
  return () => {};
};

/** This function starts one case and records its items. */
export const runWebsocketNodeCase = (one: SessionCase): Promise<SessionRun> => runLateFrameCase(openWebsocketNode, one);

/** The session target of the client of `websocket`. */
export const websocketNodeTarget: SessionTarget = {
  id: "websocket/client",
  ...WEBSOCKET_NODE,
  format: "socket-lifecycle",
  cases: WEBSOCKET_NODE_CASES,
  run: runWebsocketNodeCase,
};
