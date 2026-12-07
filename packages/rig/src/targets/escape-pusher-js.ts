/**
 * The scenarios of C008 for `pusher-js`. One group gives a `pusher:error` frame in the handshake. The other group
 * subscribes to a presence channel with the `channel_data` of the authorization hook.
 */
import pusherModule from "pusher-js";
import type { PeerAddress } from "../peer-route.ts";
import { settleWithin, startWsPeer } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The class `Pusher`. The CommonJS build gives it as the default export. */
const Pusher = pusherModule as unknown as typeof pusherModule.default;

/** The frame `pusher:connection_established` of a connection. The peer of C043 sends it too. */
export const ESTABLISHED: string = JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.1", activity_timeout: 120 }) });

/** This function gives the options of a client for `peer`, with no retry of other transports. The peer of C043 uses them too. */
export const pusherOptions = (peer: PeerAddress): ConstructorParameters<typeof Pusher>[1] => ({ cluster: "mt1", wsHost: peer.host, wsPort: peer.port, forceTLS: false, enabledTransports: ["ws"], enableStats: false });

/** This function starts a peer that sends `frame` as its first frame, and gives the first `error` event or the state `connected`. */
async function handshakeError(frame: string): Promise<EscapeOutcome> {
  const peer = await startWsPeer((socket) => socket.send(frame));
  const client = new Pusher("app-key", pusherOptions(peer));
  return settleWithin(3_000, (settle) => {
    client.connection.bind("error", (event: { readonly type: string }) => settle(`error event: ${event.type}`));
    client.connection.bind("connected", () => settle("connected"));
  });
}

/**
 * This function subscribes to a presence channel. The authorization hook gives `channelData`. The outcome is the
 * event `pusher:subscription_succeeded` or `pusher:subscription_error`.
 */
async function presence(channelData: string): Promise<EscapeOutcome> {
  const peer = await startWsPeer((socket) => {
    socket.on("message", (raw) => {
      const message = JSON.parse(String(raw)) as { readonly event: string; readonly data: { readonly channel: string } };
      if (message.event !== "pusher:subscribe") return;
      const members = JSON.stringify({ presence: { ids: ["1"], hash: { "1": {} }, count: 1 } });
      socket.send(JSON.stringify({ event: "pusher_internal:subscription_succeeded", channel: message.data.channel, data: members }));
    });
    socket.send(ESTABLISHED);
  });
  const client = new Pusher("app-key", {
    ...pusherOptions(peer),
    channelAuthorization: {
      customHandler: (_params: unknown, callback: (error: Error | null, data: { auth: string; channel_data: string }) => void) =>
        callback(null, { auth: "app-key:signature", channel_data: channelData }),
    },
  });
  return settleWithin(3_000, (settle) => {
    client.connection.bind("connected", () => {
      const channel = client.subscribe("presence-room");
      channel.bind("pusher:subscription_succeeded", () => settle("subscription succeeded"));
      channel.bind("pusher:subscription_error", (event: { readonly type: string }) => settle(`subscription error: ${event.type}`));
    });
  });
}

/** The scenarios of the target `pusher-js/socket`. */
export const scenarios: EscapeScenarios = {
  "error-code-4001": () => handshakeError(JSON.stringify({ event: "pusher:error", data: { code: 4001, message: "Application does not exist" } })),
  "error-code-null": () => handshakeError(JSON.stringify({ event: "pusher:error", data: { code: null, message: "Something went wrong" } })),
  "presence-valid": () => presence(JSON.stringify({ user_id: "1" })),
  "presence-not-json": () => presence("{user_id: 1}"),
};
