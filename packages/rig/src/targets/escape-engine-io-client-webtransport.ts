/**
 * The scenarios of C008 for the streams of the WebTransport transport of `engine.io-client`. The documentation of the
 * client names Node.js as a host of this transport, with a global `WebTransport`. Here the global is a scripted session
 * (`scripted-web-transport.ts`), so each promise of the transport can reject with no HTTP/3 peer.
 */
import { Socket } from "engine.io-client";
import { HANDSHAKE } from "./engine-io-handshake.ts";
import { settleWithin } from "./escape-peer.ts";
import { scriptedWebTransport, type TransportScript } from "./scripted-web-transport.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** This function starts a client on a session whose peer follows `script`. Each scenario has its own worker, so the global stays in it. */
function socketOn(script: TransportScript): Socket {
  Object.assign(globalThis, { WebTransport: scriptedWebTransport(script) });
  return new Socket("https://peer.invalid", { transports: ["webtransport"] });
}

/** This function gives the outcome of the handshake: the first `open`, `error` or `close` event. */
function handshake(script: TransportScript): Promise<EscapeOutcome> {
  return settleWithin(3_000, (settle) => {
    const socket = socketOn(script);
    socket.on("open", () => settle("open event"));
    socket.on("error", (error) => settle(`error event: ${error instanceof Error ? error.message : String(error)}`));
    socket.on("close", (reason) => settle(`close event: ${reason}`));
  });
}

/** This function opens a client, sends one message, and gives the first event after the open: the echo, an error or a close. */
function afterOpen(onMessage: NonNullable<TransportScript["onPacket"]>, onOpen: (stop: () => void) => void): Promise<EscapeOutcome> {
  return settleWithin(3_000, (settle) => {
    let stop = (): void => undefined;
    const socket = socketOn({
      onStream: (stream) => void (stop = stream.stop),
      onPacket: (packet, stream) => (packet === "0" ? stream.send(`0${HANDSHAKE}`) : onMessage(packet, stream)),
    });
    socket.on("open", () => {
      onOpen(stop);
      socket.send("hello");
    });
    socket.on("message", (data) => settle(`message event: ${String(data)}`));
    socket.on("error", (error) => settle(`error event: ${error instanceof Error ? error.message : String(error)}`));
    socket.on("close", (reason) => settle(`close event: ${reason}`));
  });
}

/** The scenarios of the target `engine.io-client/webtransport-streams`. */
export const scenarios: EscapeScenarios = {
  "wt-open-valid": () => handshake({ onPacket: (packet, stream) => packet === "0" && stream.send(`0${HANDSHAKE}`) }),
  "wt-session-refused": () => handshake({ refuse: true }),
  "wt-session-lost-before-stream": () => handshake({ loseBeforeStream: true }),
  "wt-stream-stopped-at-open": () => handshake({ onStream: (stream) => stream.stop() }),
  "wt-message-valid": () => afterOpen((packet, stream) => stream.send(packet), () => undefined),
  "wt-stream-stopped-after-open": () => afterOpen(() => undefined, (stop) => stop()),
};
