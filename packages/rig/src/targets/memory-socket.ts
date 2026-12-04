/**
 * A `WebSocket` in memory for the value probes. A socket opens after one timer, and gives each frame of the client to
 * its peer after one timer. No frame leaves the process. As a DOM `EventTarget` does, a socket catches the exception of
 * each handler and listener, keeps it in `reported`, and starts the next listener.
 */

/** A listener of a `MemorySocket`. */
type Listener = (event: unknown) => void;

/** The peer of a `MemorySocket`: it gets each frame that the client sends. */
export type MemoryPeer = (socket: MemorySocket, data: string) => void;

/** A `WebSocket` in memory. A class of `memorySockets` binds it to one peer. */
export class MemorySocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "arraybuffer";
  readonly protocol: string;
  readonly url: string;
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: string }) => void) | null = null;
  /** The exceptions of the handlers and listeners, in the order that they occur. */
  readonly reported: unknown[] = [];
  private readonly peer: MemoryPeer;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(url: string, protocols: string | string[] | undefined, peer: MemoryPeer) {
    this.url = url;
    this.peer = peer;
    this.protocol = Array.isArray(protocols) ? (protocols[0] ?? "") : (protocols ?? "");
    setTimeout(() => {
      this.readyState = MemorySocket.OPEN;
      this.fire("open", { type: "open" });
    }, 1);
  }

  send(data: string): void {
    setTimeout(() => this.peer(this, data), 1);
  }

  /** This method gives `data` to the client after one timer, if the socket is open at that time. */
  deliver(data: string): void {
    setTimeout(() => {
      if (this.readyState === MemorySocket.OPEN) this.fire("message", { type: "message", data });
    }, 1);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= MemorySocket.CLOSING) return;
    this.readyState = MemorySocket.CLOSED;
    setTimeout(() => this.fire("close", { type: "close", code, reason, wasClean: true }), 1);
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    if (!list.includes(listener)) this.listeners.set(type, [...list, listener]);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((one) => one !== listener),
    );
  }

  /** This method starts the handler `on<type>` and then each listener of `type`. */
  private fire(type: "open" | "message" | "close", event: unknown): void {
    const handler = { open: this.onopen, message: this.onmessage, close: this.onclose }[type] as Listener | null;
    for (const one of [...(handler === null ? [] : [handler]), ...(this.listeners.get(type) ?? [])]) {
      try {
        one(event);
      } catch (error) {
        this.reported.push(error);
      }
    }
  }
}

/** A class of sockets in memory that share one peer, and each socket of the class in the order of its start. */
export interface MemorySockets {
  readonly Socket: new (url: string, protocols?: string | string[]) => MemorySocket;
  readonly sockets: readonly MemorySocket[];
}

/** This function gives a class of sockets in memory whose frames go to `peer`. */
export function memorySockets(peer: MemoryPeer): MemorySockets {
  const sockets: MemorySocket[] = [];
  class BoundSocket extends MemorySocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, peer);
      sockets.push(this);
    }
  }
  return { Socket: BoundSocket, sockets };
}
