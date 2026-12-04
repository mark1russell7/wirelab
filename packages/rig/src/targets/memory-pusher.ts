/**
 * A `pusher-js` client on sockets in memory, for the value probes. The class of the sockets greets each socket with the
 * handshake of the Pusher protocol 7. No frame leaves the process.
 */
import pusherModule from "pusher-js";
import { memorySockets, type MemoryPeer, type MemorySocket } from "./memory-socket.ts";

/** The class `Pusher`. The CommonJS build gives it as the default export. */
export const Pusher = pusherModule as unknown as typeof pusherModule.default;

/** A client of `pusher-js`. */
export type PusherClient = InstanceType<typeof Pusher>;

/** The part of `Pusher.Runtime` that gives the `WebSocket` class of the transport `ws`. */
interface PusherRuntime {
  getWebSocketAPI(): unknown;
}

/** The handshake of the Pusher protocol 7 for the connection `n`. */
const pusherHandshake = (n: number): string =>
  JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: `${String(n)}.1`, activity_timeout: 120 }) });

/**
 * This function makes a `pusher-js` client on sockets in memory whose frames go to `peer`, and gives the result of
 * `use`. Each socket gets the handshake after its open. At the end, the client disconnects and the old socket class
 * of `Pusher.Runtime` comes back.
 */
export async function withMemoryPusher<T>(peer: MemoryPeer, use: (client: PusherClient, sockets: readonly MemorySocket[]) => Promise<T>): Promise<T> {
  const { Socket, sockets } = memorySockets(peer);
  class Greeting extends Socket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols);
      this.deliver(pusherHandshake(sockets.length));
    }
  }
  // `Pusher.Runtime` is a public static of the class. The case sets its socket class, and puts the old one back at the end.
  const runtime = Pusher.Runtime as unknown as PusherRuntime;
  const original = runtime.getWebSocketAPI;
  runtime.getWebSocketAPI = () => Greeting;
  const client = new Pusher("rig-key", { cluster: "mt1", wsHost: "peer.invalid", forceTLS: false, enabledTransports: ["ws"], enableStats: false });
  try {
    return await use(client, sockets);
  } finally {
    client.disconnect();
    runtime.getWebSocketAPI = original;
  }
}
