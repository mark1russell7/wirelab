/**
 * The session target of `@stomp/stompjs`. A STOMP 1.2 peer on a socket in memory sends one `MESSAGE` frame for the
 * subscription of the client, and then one more. The callback of the first message ends the subscription or the
 * connection. A socket in memory gives no message after its close, as the WHATWG `WebSocket` does.
 *
 * - A `message batch` is two STOMP frames in one WebSocket message. The parser of the client accepts this form.
 * - A `data` item is a `MESSAGE` frame in a later WebSocket message.
 *
 * `deactivate()` with no option sends `DISCONNECT` and waits for the receipt. Messages can cross in that time, so the
 * target has no case of it.
 */
import { Client, type StompSubscription } from "@stomp/stompjs";
import { memorySockets, type MemoryPeer } from "./memory-socket.ts";
import { LATE_DELAY_MS, LATE_ITEM, pause, SESSION_WINDOW_MS, sessionLog, VALID_ITEM } from "./session-record.ts";
import { STOMPJS } from "./stompjs.ts";
import type { SessionCase, SessionRun, SessionTarget } from "./target.ts";

/** The id of the subscription. */
const SUBSCRIPTION = "sub-1";

/** The calls that end a subscription or a connection at once, by the text of the case. */
const ENDS: Readonly<Record<string, (client: Client, subscription: StompSubscription) => void>> = {
  "unsubscribe()": (_client, subscription) => subscription.unsubscribe(),
  "forceDisconnect()": (client) => client.forceDisconnect(),
  "deactivate({ force: true })": (client) => void client.deactivate({ force: true }),
};

/** This function gives a `MESSAGE` frame of the subscription with the body `body`. */
const messageFrame = (body: string): string => `MESSAGE\nsubscription:${SUBSCRIPTION}\nmessage-id:${body}\ndestination:/queue/rig\n\n${body}\0`;

/** This function gives the WebSocket messages of the peer after the `SUBSCRIBE` frame of the client. */
export function stompMessagesOf(one: SessionCase): readonly string[] {
  const valid = messageFrame(VALID_ITEM);
  const late = messageFrame(LATE_ITEM);
  return one.frame === "message batch" ? [valid + late] : [valid, late];
}

/** This function starts one case and gives its record. The callback of the subscription records each message. */
async function runCase(one: SessionCase): Promise<SessionRun> {
  const end = ENDS[one.variant];
  if (end === undefined) throw new Error(`The target has no call "${one.variant}".`);
  const log = sessionLog();
  const peer: MemoryPeer = (socket, data) => {
    if (data.startsWith("CONNECT")) socket.deliver("CONNECTED\nversion:1.2\n\n\0");
    if (!data.startsWith("SUBSCRIBE")) return;
    for (const [index, message] of stompMessagesOf(one).entries()) setTimeout(() => socket.deliver(message), index * LATE_DELAY_MS);
  };
  const { Socket } = memorySockets(peer);
  const client = new Client({
    webSocketFactory: () => new Socket("ws://peer.invalid") as unknown as WebSocket,
    reconnectDelay: 0,
    heartbeatIncoming: 0,
    heartbeatOutgoing: 0,
  });
  client.onConnect = () => {
    const subscription = client.subscribe(
      "/queue/rig",
      (message) => {
        log.item(message.body);
        if (message.body === VALID_ITEM) end(client, subscription);
      },
      { id: SUBSCRIPTION },
    );
  };
  try {
    client.activate();
    await pause(SESSION_WINDOW_MS);
    return log.run();
  } finally {
    await client.deactivate({ force: true });
  }
}

/** The session target of `@stomp/stompjs`. The variant is the call that ends the session. */
export const stompSessionTarget: SessionTarget = {
  id: "stompjs/session",
  ...STOMPJS,
  format: "text-frame-headers",
  cases: Object.keys(ENDS).flatMap((variant): SessionCase[] => [
    { after: "local close()", frame: "message batch", direction: "inbound", variant },
    { after: "local close()", frame: "data", direction: "inbound", variant },
  ]),
  run: runCase,
};
