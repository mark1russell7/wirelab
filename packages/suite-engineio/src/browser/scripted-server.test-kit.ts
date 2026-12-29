/// <reference lib="dom" />
/**
 * The page side of the scripted servers. In the browser mode of a suite, this module takes the place of
 * `@mark1russell7/rigor-testkit/http`. The server runs in Node.js, and the page has a copy of its records. The copy
 * follows the server with a delay of some milliseconds. The function `until` of `../wait.ts` reads the copy again.
 */
import type { ReceivedWebSocketFrame, ScriptedRequest, ScriptedServer, ScriptedServerOptions, WebSocketConnection } from "@mark1russell7/rigor-testkit/http";
import { commands } from "vitest/browser";
import { followedBy, type RecordsCopy } from "../wait.ts";
import type { scriptedServerClose, scriptedServerRecords, scriptedServerStart } from "./commands.ts";
import { pack, unpack } from "./wire.ts";

/** The parameters of a command after its context. */
type Rest<F> = F extends (context: unknown, ...rest: infer R) => infer O ? (...rest: R) => O : never;

/** The commands of `commands.ts`, as the page calls them. */
const calls = commands as unknown as {
  readonly scriptedServerStart: Rest<typeof scriptedServerStart>;
  readonly scriptedServerRecords: Rest<typeof scriptedServerRecords>;
  readonly scriptedServerClose: Rest<typeof scriptedServerClose>;
};

/** The records of a server, with the messages of each WebSocket connection. */
interface Records {
  readonly requests: readonly ScriptedRequest[];
  readonly webSockets: readonly (WebSocketConnection & { readonly messages: readonly (string | Uint8Array)[] })[];
}

/** The messages of each list of frames. Node.js joins the frames to messages, because the testkit does it with a `Buffer`. */
const messagesByFrames = new WeakMap<readonly unknown[], readonly (string | Uint8Array)[]>();

/** This function gives the messages of a list of frames of a server of this module. */
export function messagesOf(frames: readonly Pick<ReceivedWebSocketFrame, "fin" | "opcode" | "payload">[]): (string | Uint8Array)[] {
  if (frames.length === 0) return [];
  const messages = messagesByFrames.get(frames);
  if (messages === undefined) throw new Error("messagesOf in a page reads only the frames of a scripted server.");
  return [...messages];
}

/** A scripted server with a copy of its records. */
export interface PageServer extends ScriptedServer, RecordsCopy {}

/** This function starts a scripted server in Node.js, and gives the server with a copy of its records. */
export async function startScriptedServer(options: ScriptedServerOptions): Promise<PageServer> {
  const started = unpack(await calls.scriptedServerStart(pack(options), location.origin)) as Pick<ScriptedServer, "url" | "host" | "port" | "webSocketUrl"> & { readonly id: number };
  let records: Records = { requests: [], webSockets: [] };
  let last = "";
  let closed = false;
  let refreshes = 0;
  const take = (text: string): void => {
    if (text === "" || text === last) return;
    last = text;
    records = unpack(text) as Records;
    for (const connection of records.webSockets) messagesByFrames.set(connection.frames, connection.messages);
  };
  const follow = async (): Promise<void> => {
    while (!closed) {
      const before = refreshes;
      const text = await calls.scriptedServerRecords(started.id, last);
      // The last records come from the close of the server. After a refresh, this text can be older than the copy.
      if (!closed && before === refreshes) take(text);
    }
  };
  const following = follow();
  const refresh = async (): Promise<void> => {
    const text = await calls.scriptedServerRecords(started.id, "");
    if (closed) return;
    refreshes += 1;
    take(text);
  };
  const forget = followedBy({ refresh });
  return {
    url: started.url,
    host: started.host,
    port: started.port,
    webSocketUrl: started.webSocketUrl,
    get requests() {
      return records.requests;
    },
    get webSockets() {
      return records.webSockets;
    },
    refresh,
    close: async () => {
      if (closed) return;
      closed = true;
      forget();
      take(await calls.scriptedServerClose(started.id));
      await following;
    },
  };
}
