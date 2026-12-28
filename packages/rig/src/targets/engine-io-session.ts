/**
 * The session targets of `engine.io-client`: one target for each transport for Node.js. An Engine.IO 4 peer sends one
 * message and then one item after the end. The end is a call of `close()` in the `message` listener, or the packet
 * `close` of the peer. A polling transport gets all the packets in one payload.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Fetch, NodeWebSocket, NodeXHR, Socket, type TransportCtor } from "engine.io-client";
import { WebSocketServer } from "ws";
import { LATE_ITEM, pause, SESSION_WINDOW_MS, sessionLog, VALID_ITEM } from "./session-record.ts";
import type { SessionCase, SessionRun, SessionTarget } from "./target.ts";

/** The package and the version of the targets. The version is the version that the workspace installs. */
const ENGINE_IO = { package: "engine.io-client", version: "6.6.8" } as const;

/** The transports of the targets, by name. */
const TRANSPORTS = { websocket: NodeWebSocket, "polling-xhr": NodeXHR, "polling-fetch": Fetch } as const;

/** The name of a transport of the targets. */
type TransportName = keyof typeof TRANSPORTS;

/** The packet `open` of the peer, with a heartbeat that is longer than each case. */
const OPEN_PACKET = `0${JSON.stringify({ sid: "rig", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`;

/** The packet `close` of the peer. */
const CLOSE_PACKET = "1";

/** The separator of the packets of a polling payload. */
const RECORD_SEPARATOR = "\u001e";

/** This function gives the packets of the peer after the packet `open`. A packet `4` is a message. */
export function enginePacketsOf(one: SessionCase): readonly string[] {
  const valid = `4${VALID_ITEM}`;
  const late = one.frame === "trailer" ? CLOSE_PACKET : `4${LATE_ITEM}`;
  if (one.after === "local close()") return [valid, late];
  return one.after === "end-of-stream frame" ? [valid, CLOSE_PACKET, late] : [valid, CLOSE_PACKET, CLOSE_PACKET, late];
}

/** This function starts one case on one transport and gives its record. */
async function runCase(transport: TransportName, one: SessionCase): Promise<SessionRun> {
  const packets = enginePacketsOf(one);
  let polls = 0;
  const http = createServer((request, response) => {
    if (request.method === "POST") {
      request.resume();
      response.end("ok");
      return;
    }
    polls += 1;
    if (polls === 1) response.end(OPEN_PACKET);
    else if (polls === 2) response.end(packets.join(RECORD_SEPARATOR));
    // Each later poll stays open until the end of the case.
  });
  const sockets = new WebSocketServer({ server: http });
  sockets.on("connection", (socket) => {
    for (const packet of [OPEN_PACKET, ...packets]) socket.send(packet);
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const client = new Socket(`http://127.0.0.1:${String((http.address() as AddressInfo).port)}`, {
    transports: [TRANSPORTS[transport] as unknown as TransportCtor],
  });
  const log = sessionLog();
  client.on("message", (data: unknown) => {
    log.item(data);
    if (one.after === "local close()" && data === VALID_ITEM) client.close();
  });
  client.on("close", () => log.end("close"));
  try {
    await pause(SESSION_WINDOW_MS);
    return log.run();
  } finally {
    client.close();
    for (const socket of sockets.clients) socket.terminate();
    http.closeAllConnections();
    await new Promise((resolve) => http.close(resolve));
  }
}

/** This function gives the cases of a transport. The variant is the transport. */
const casesOf = (variant: TransportName): readonly SessionCase[] => [
  { after: "local close()", frame: "data", direction: "inbound", variant },
  { after: "local close()", frame: "trailer", direction: "inbound", variant },
  { after: "end-of-stream frame", frame: "data", direction: "inbound", variant },
  { after: "second end-of-stream", frame: "data", direction: "inbound", variant },
];

/** The session targets of `engine.io-client`, one for each transport. */
export const engineIoSessionTargets: readonly SessionTarget[] = (Object.keys(TRANSPORTS) as TransportName[]).map((transport) => ({
  id: `engine.io-client/session-${transport}`,
  ...ENGINE_IO,
  format: "text-frame-headers",
  cases: casesOf(transport),
  run: (one) => runCase(transport, one),
}));
