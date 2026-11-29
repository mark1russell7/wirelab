/**
 * The scenarios of C008 for `engine.io-client`. The peer gives the open packet of the handshake. The client settles on
 * its `open`, `error` or `close` event: the documented outcomes of a handshake.
 */
import { Fetch, Socket } from "engine.io-client";
import { settleWithin, startHttpPeer, startWsPeer } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The data of a valid open packet. */
const HANDSHAKE = JSON.stringify({ sid: "s1", upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 });

/** This function gives the outcome of the handshake of `socket`: its first `open`, `error` or `close` event. */
function handshakeOutcome(socket: Socket): Promise<EscapeOutcome> {
  return settleWithin(3_000, (settle) => {
    socket.on("open", () => settle("open event"));
    socket.on("error", (error) => settle(`error event: ${error instanceof Error ? error.message : String(error)}`));
    socket.on("close", (reason) => settle(`close event: ${reason}`));
  });
}

/** This function starts a WebSocket peer that sends `packet` as its first frame, and a client on the WebSocket transport. */
async function overWebSocket(packet: string): Promise<EscapeOutcome> {
  const port = await startWsPeer((socket) => socket.send(packet));
  return handshakeOutcome(new Socket(`http://127.0.0.1:${String(port)}`, { transports: ["websocket"] }));
}

/**
 * This function starts an HTTP peer and a client on the Fetch transport. The peer gives the open packet to the first
 * poll. With `cut`, the peer sends the fields and a part of the body, and then closes the connection.
 */
async function overFetch(cut: boolean): Promise<EscapeOutcome> {
  const body = `0${HANDSHAKE}`;
  const port = await startHttpPeer((request, response) => {
    if (request.method !== "GET") {
      response.end("ok");
      return;
    }
    // The field content-length of a cut body names 100 bytes more than the peer sends.
    response.writeHead(200, { "content-type": "text/plain; charset=UTF-8", "content-length": String(body.length + (cut ? 100 : 0)) });
    if (cut) {
      response.write(body.slice(0, 10));
      setTimeout(() => request.socket.destroy(), 50);
    } else response.end(body);
  });
  return handshakeOutcome(new Socket(`http://127.0.0.1:${String(port)}`, { transports: [Fetch] }));
}

/** The scenarios of the target `engine.io-client/handshake`. */
export const scenarios: EscapeScenarios = {
  "ws-open-valid": () => overWebSocket(`0${HANDSHAKE}`),
  "ws-open-not-json": () => overWebSocket("0{this is not JSON"),
  "ws-open-null": () => overWebSocket("0null"),
  "fetch-open-valid": () => overFetch(false),
  "fetch-body-cut": () => overFetch(true),
};
