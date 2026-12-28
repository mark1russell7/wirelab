/**
 * The Node.js side of the scripted servers of a page. The commands of Vitest start a scripted server of
 * `@mark1russell7/rigor-testkit` in the process of Vitest, and they give its records to the page.
 */
import { messagesOf, startScriptedServer, type ScriptedReply, type ScriptedServer, type ScriptedServerOptions } from "@mark1russell7/rigor-testkit/http";
import { pack, unpack } from "./wire.ts";

/** The time in ms between two reads of the records of a server. */
const readMs = 4;

/** The largest time in ms that a read of the records waits for a change. */
const holdMs = 1_000;

/** The servers that run, by number. */
const servers = new Map<number, ScriptedServer>();

let count = 0;

/**
 * This function gives a reply that a page of another origin can read. The page and the scripted server have different
 * ports, thus the browser hides each reply that does not name the origin of the page.
 */
function readable(reply: ScriptedReply, origin: string): ScriptedReply {
  return { ...reply, fields: { ...reply.fields, "access-control-allow-origin": origin, "access-control-allow-credentials": "true" } };
}

/** This function gives the options of a scripted server with each reply readable for the page at `origin`. */
export function readableFor(options: ScriptedServerOptions, origin: string): ScriptedServerOptions {
  return {
    ...options,
    routes: options.routes.map((route) => ({ ...route, replies: route.replies.map((reply) => readable(reply, origin)) })),
    unmatched: readable(options.unmatched ?? { status: 404 }, origin),
  };
}

/** This function gives the text form of the records of a server. Each WebSocket connection has its messages with it. */
function recordsOf(server: ScriptedServer): string {
  return pack({ requests: server.requests, webSockets: server.webSockets.map((connection) => ({ ...connection, messages: messagesOf(connection.frames) })) });
}

/** This command starts a scripted server for a page, and gives its number and its addresses. */
export async function scriptedServerStart(_: unknown, options: string, origin: string): Promise<string> {
  const server = await startScriptedServer(readableFor(unpack(options) as ScriptedServerOptions, origin));
  count += 1;
  servers.set(count, server);
  return pack({ id: count, url: server.url, host: server.host, port: server.port, webSocketUrl: server.webSocketUrl });
}

/**
 * This command gives the records of a server when they are different from `last`. With no change, it waits one second,
 * and then it gives `last`. It gives an empty text after the server closed.
 */
export async function scriptedServerRecords(_: unknown, id: number, last: string): Promise<string> {
  const end = performance.now() + holdMs;
  for (;;) {
    const server = servers.get(id);
    if (server === undefined) return "";
    const records = recordsOf(server);
    if (records !== last || performance.now() >= end) return records;
    await new Promise((resolve) => setTimeout(resolve, readMs));
  }
}

/** This command closes a server, and gives its last records. */
export async function scriptedServerClose(_: unknown, id: number): Promise<string> {
  const server = servers.get(id);
  if (server === undefined) return "";
  await server.close();
  servers.delete(id);
  return recordsOf(server);
}
