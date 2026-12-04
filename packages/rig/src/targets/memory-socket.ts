/**
 * A `WebSocket` in memory for the value probes. A socket opens after one timer, and gives each frame of the client to
 * its peer after one timer. No frame leaves the process.
 */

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
  private readonly peer: MemoryPeer;

  constructor(url: string, protocols: string | string[] | undefined, peer: MemoryPeer) {
    this.url = url;
    this.peer = peer;
    this.protocol = Array.isArray(protocols) ? (protocols[0] ?? "") : (protocols ?? "");
    setTimeout(() => {
      this.readyState = MemorySocket.OPEN;
      this.onopen?.({});
    }, 1);
  }

  send(data: string): void {
    setTimeout(() => this.peer(this, data), 1);
  }

  /** This method gives `data` to the client after one timer, if the socket is open at that time. */
  deliver(data: string): void {
    setTimeout(() => {
      if (this.readyState === MemorySocket.OPEN) this.onmessage?.({ data });
    }, 1);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= MemorySocket.CLOSING) return;
    this.readyState = MemorySocket.CLOSED;
    setTimeout(() => this.onclose?.({ code, reason, wasClean: true }), 1);
  }

  addEventListener(): void {}

  removeEventListener(): void {}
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
