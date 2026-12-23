/**
 * A scripted `WebTransport` for the scenarios in Node.js. Node.js has no `WebTransport`, and a real session needs an
 * HTTP/3 peer. The streams are the WHATWG streams of Node.js, so a promise of the client rejects as the standard says.
 * The peer is a function in the same process: it can refuse the session, lose it, or stop the stream of the client.
 *
 * See https://www.w3.org/TR/webtransport/ for the promises of a session and of its streams.
 */

/** The error of a session or a stream. Its `source` tells which of the two failed, as `WebTransportError` does. */
export class ScriptedTransportError extends Error {
  override readonly name = "WebTransportError";
  readonly source: "session" | "stream";
  constructor(message: string, source: "session" | "stream") {
    super(message);
    this.source = source;
  }
}

/** The peer side of the one bidirectional stream of a session. */
export interface ScriptedStream {
  /** This function sends `packet` to the client as one text frame. */
  readonly send: (packet: string) => void;
  /** This function refuses more bytes from the client, as a peer does with `STOP_SENDING`. */
  readonly stop: () => void;
}

/** The script of the peer. */
export interface TransportScript {
  /** The peer refuses the session: the promises `ready` and `closed` reject. */
  readonly refuse?: boolean;
  /** The session ends after `ready` and before the client has its stream: `createBidirectionalStream` rejects. */
  readonly loseBeforeStream?: boolean;
  /** This function gets the stream before the client writes a byte. */
  readonly onStream?: (stream: ScriptedStream) => void;
  /** This function gets the text of each frame from the client. */
  readonly onPacket?: (packet: string, stream: ScriptedStream) => void;
}

/** This function gives the frame of a text packet: one byte of length below 126, or the byte 126 and two bytes of length. */
export function textFrame(packet: string): Uint8Array {
  const payload = new TextEncoder().encode(packet);
  if (payload.length > 0xffff) throw new Error("A scripted packet has 65535 bytes at most.");
  const header = payload.length < 126 ? [payload.length] : [126, payload.length >> 8, payload.length & 0xff];
  return Uint8Array.from([...header, ...payload]);
}

/** This function gives a reader of frames. The reader keeps the bytes of a frame that is not complete. */
export function frameReader(onPacket: (packet: string) => void): (chunk: Uint8Array) => void {
  let bytes: number[] = [];
  return (chunk) => {
    bytes = [...bytes, ...chunk];
    for (;;) {
      const first = (bytes[0] ?? 0) & 0x7f;
      if (first === 127) throw new Error("A frame of the client is longer than 65535 bytes.");
      const start = first === 126 ? 3 : 1;
      if (bytes.length < start) return;
      const end = start + (first === 126 ? (bytes[1] ?? 0) * 256 + (bytes[2] ?? 0) : first);
      if (bytes.length < end) return;
      onPacket(new TextDecoder().decode(Uint8Array.from(bytes.slice(start, end))));
      bytes = bytes.slice(end);
    }
  };
}

/** The `WebTransport` class that a script gives. */
export interface ScriptedTransport {
  readonly ready: Promise<undefined>;
  readonly closed: Promise<unknown>;
  createBidirectionalStream(): Promise<{ readonly readable: ReadableStream<Uint8Array>; readonly writable: WritableStream<Uint8Array> }>;
  close(): void;
}

/** This function gives a `WebTransport` class whose peer follows `script`. */
export function scriptedWebTransport(script: TransportScript): new (url: string) => ScriptedTransport {
  return class implements ScriptedTransport {
    readonly ready: Promise<undefined>;
    readonly closed: Promise<unknown>;
    readonly #end: (value: unknown) => void;
    readonly #fail: (error: Error) => void;

    constructor(url: string) {
      // The constructor of the standard refuses each URL that is not an https URL
      if (new URL(url).protocol !== "https:") throw new SyntaxError("The URL of a session has the scheme https.");
      const closed = Promise.withResolvers<unknown>();
      this.closed = closed.promise;
      this.#end = closed.resolve;
      this.#fail = closed.reject;
      if (script.refuse === true) {
        const error = new ScriptedTransportError("The peer refused the session.", "session");
        this.ready = Promise.reject(error);
        this.#fail(error);
      } else this.ready = Promise.resolve(undefined);
      // The standard marks both promises as handled. Only a promise that the client derives from them can escape
      for (const one of [this.ready, this.closed]) one.catch(() => undefined);
    }

    async createBidirectionalStream(): Promise<{ readonly readable: ReadableStream<Uint8Array>; readonly writable: WritableStream<Uint8Array> }> {
      if (script.loseBeforeStream === true) {
        this.#fail(new ScriptedTransportError("The session is lost.", "session"));
        throw new DOMException("The session is closed.", "InvalidStateError");
      }
      let toClient: ReadableStreamDefaultController<Uint8Array> | undefined;
      let fromClient: WritableStreamDefaultController | undefined;
      const stream: ScriptedStream = {
        send: (packet) => toClient?.enqueue(textFrame(packet)),
        stop: () => fromClient?.error(new ScriptedTransportError("The peer stopped the stream.", "stream")),
      };
      const read = frameReader((packet) => script.onPacket?.(packet, stream));
      const readable = new ReadableStream<Uint8Array>({ start: (controller) => void (toClient = controller) });
      const writable = new WritableStream<Uint8Array>({ start: (controller) => void (fromClient = controller), write: (chunk) => read(chunk) });
      script.onStream?.(stream);
      return { readable, writable };
    }

    close(): void {
      this.#end({ closeCode: 0, reason: "" });
    }
  };
}
