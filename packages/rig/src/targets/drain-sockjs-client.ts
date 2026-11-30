/**
 * The scenarios of C004 for `sockjs-client`, on the scripted server of `@wirelab/suite-sockjs`. The client closes
 * after an open, or while a transport connects. The scripted server ends each connection at its close. So a held
 * request of `/info` (F0068) ends there, and W26-R33 adds a peer that leaves it open.
 */
import { openFrame, startSession, until } from "@wirelab/suite-sockjs";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The option `timeout` of the client in ms. A transport timer that stays after `close()` keeps the worker alive this long. */
const TIMEOUT_MS = 6_000;

/** This function opens a session on the WebSocket transport, waits for the open event, and then ends the session. */
async function closeAfterOpen(): Promise<EscapeOutcome> {
  const s = await startSession({ frames: [openFrame] }, { transports: ["websocket"], timeout: TIMEOUT_MS });
  try {
    await s.opened(3_000);
    return { settled: true, outcome: "open event, then close()" };
  } finally {
    await s.end();
  }
}

/**
 * This function starts the transport `xhr-streaming`. The server sends the prelude and holds the reply with no open
 * frame. When the receiving request arrives, the client closes.
 */
async function closeWhileTransportConnects(): Promise<EscapeOutcome> {
  const s = await startSession({ info: { websocket: false }, frames: [] }, { transports: ["xhr-streaming"], timeout: TIMEOUT_MS });
  try {
    await until(() => s.receives().length > 0, 3_000);
    s.socket.close();
    await until(() => s.closed() !== undefined, 3_000);
    return { settled: true, outcome: "close() while xhr-streaming connects, then a close event" };
  } finally {
    await s.end();
  }
}

/** The scenarios of the target `sockjs-client/timers`. */
export const scenarios: EscapeScenarios = {
  "close-after-open": closeAfterOpen,
  "close-while-transport-connects": closeWhileTransportConnects,
};
