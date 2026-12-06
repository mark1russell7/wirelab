/**
 * The targets of C049. A client does not send its credentials on a path that needs them. Each case gives a client one
 * credential and one path. A peer records the credential of each message or request that it gets. A correct client
 * sends the credential on each of them.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { RealtimeClient } from "@supabase/realtime-js";
import { Fetch, Socket } from "engine.io-client";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { outcomeOf } from "../outcome.ts";
import { REALTIME_JS } from "./realtime-js.ts";
import type { ValueCase, ValueTarget } from "./target.ts";
import { bodyOf, closeServer, listen } from "./transport-paths.ts";
import { tick, until } from "./until.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The time in milliseconds that a case waits for a late message after the last expected message. */
const SETTLE_MS = 300;

/** The limit in milliseconds of the wait for the messages of a client. */
const REPLY_MS = 3_000;

/** The credential of a case: a value of the dimension `credential` of C049. */
type Credential = "access token" | "same-origin cookie";

/** The path of a case: a value of the dimension `path` of C049. */
type Path = "first join" | "fetch transport";

/** The fields of one case of C049. A bad case gives the credential in the way of the finding. A control gives it in a way that works. */
interface CredentialCase {
  readonly credential: Credential;
  readonly path: Path;
  readonly what: string;
  readonly bad: boolean;
  readonly expected: readonly string[];
  readonly run: () => Promise<readonly string[]>;
}

/** This function makes one case of C049. Its detail starts with the credential and the path, the cell of the case. */
function credentialCase(one: CredentialCase): ValueCase {
  return {
    dims: { credential: one.credential, path: one.path },
    detail: `${one.credential} | ${one.path} | ${one.what}`,
    ...(one.bad ? {} : { control: true }),
    expected: one.expected,
    run: () => outcomeOf(one.run, LIMIT_MS),
  };
}

/** The access token that the app gives the client of Realtime. */
export const ACCESS_TOKEN = "c049-token";

/** The topic of the channel of the Realtime cases. The client adds the prefix `realtime:` to the name `room`. */
const ROOM_TOPIC = "realtime:room";

/** One text message of the JSON format of Phoenix 2.0.0. It has the join ref, the ref, the topic, the event and the payload. */
type PhoenixMessage = readonly [string | null, string | null, string, string, unknown];

/**
 * This function gives the line of one message at the Realtime peer: a join or a push of a token. The line has the
 * access token of the payload, or tells that the payload has no access token.
 */
export function tokenLine(event: string, topic: string, payload: unknown): string {
  const token = typeof payload === "object" && payload !== null && "access_token" in payload ? payload.access_token : undefined;
  return typeof token === "string" ? `${event} ${topic}: access token ${token}` : `${event} ${topic}: no access token`;
}

/**
 * The 3 ways of the Realtime cases to give the token. `callback`: the option `accessToken` only. `callback and setAuth()`:
 * the app also waits for `setAuth()` before `subscribe()`. `setAuth(token)`: the app gives the token with no callback.
 */
export type TokenSource = "callback" | "callback and setAuth()" | "setAuth(token)";

/** This function gives the token of the option `accessToken`, as the callback of an app does. */
const tokenCallback = (): Promise<string | null> => Promise.resolve(ACCESS_TOKEN);

/**
 * This function starts a Realtime peer and a client of `@supabase/realtime-js`. The client gets the token from `source`
 * and joins one channel. The peer answers each join and each heartbeat. The function gives the line of each join and
 * of each push of a token that the peer gets.
 */
export async function joinLines(source: TokenSource): Promise<string[]> {
  const lines: string[] = [];
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket: WebSocket) => {
    socket.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) return;
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      const [joinRef, ref, topic, event, payload] = JSON.parse(bytes.toString("utf8")) as PhoenixMessage;
      if (event === "phx_join" || event === "access_token") lines.push(tokenLine(event, topic, payload));
      if (event === "phx_join" || event === "heartbeat") socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]));
    });
  });
  const authority = await listen(server);
  const options = { params: { apikey: "anon" }, logger: () => undefined };
  const client = new RealtimeClient(`ws://${authority}/realtime/v1`, source === "setAuth(token)" ? options : { ...options, accessToken: tokenCallback });
  try {
    if (source === "setAuth(token)") await client.setAuth(ACCESS_TOKEN);
    if (source === "callback and setAuth()") await client.setAuth();
    const channel = client.channel("room");
    await new Promise<void>((resolve, reject) => {
      channel.subscribe((status, error) => {
        if (status === "SUBSCRIBED") resolve();
        else reject(error ?? new Error(`The channel did not join: ${status}.`));
      });
    });
    // A client can push the token after the join. The wait gives such a push the time to arrive.
    await tick(SETTLE_MS);
    return [...lines];
  } finally {
    // A client with no connection can keep its disconnect open, so the wait for it has a limit.
    await Promise.race([client.disconnect(), tick(SETTLE_MS)]);
    for (const socket of sockets.clients) socket.terminate();
    await new Promise((resolve) => sockets.close(resolve));
    await closeServer(server);
  }
}

/** The line of a correct client of the Realtime cases: the first join has the token. */
const joinOk: readonly string[] = [tokenLine("phx_join", ROOM_TOPIC, { access_token: ACCESS_TOKEN })];

/**
 * The target `realtime-js/join-token`. With the option `accessToken`, `subscribe()` starts `setAuth()` and does not
 * wait for it. Thus the first `phx_join` of `@supabase/realtime-js` 2.119.2 has no token. Later, `setAuth()` finds the
 * same token, so the client does not push it (F0017).
 */
export const realtimeJoinTokenTarget: ValueTarget = {
  id: "realtime-js/join-token",
  ...REALTIME_JS,
  cases: [
    credentialCase({
      credential: "access token",
      path: "first join",
      what: "setAuth(token) with no accessToken callback, then subscribe()",
      bad: false,
      expected: joinOk,
      run: () => joinLines("setAuth(token)"),
    }),
    credentialCase({
      credential: "access token",
      path: "first join",
      what: "an accessToken callback, setAuth() before subscribe()",
      bad: false,
      expected: joinOk,
      run: () => joinLines("callback and setAuth()"),
    }),
    credentialCase({
      credential: "access token",
      path: "first join",
      what: "an accessToken callback, then subscribe()",
      bad: true,
      expected: joinOk,
      run: () => joinLines("callback"),
    }),
  ],
};

/** The cookie of the page of the Engine.IO cases: the sticky-session cookie of a load balancer. */
export const PAGE_COOKIE = "lb_route=node-a";

/**
 * This function gives the `fetch` of a page at `origin`, with the cookie `PAGE_COOKIE` of that origin. It applies the
 * credentials rule of the Fetch standard. The modes `same-origin` and `include` send the cookie to `origin`. The mode
 * `omit` sends no cookie. The fetch of Node.js has no cookies, so this function plays the browser.
 */
export function pageFetch(origin: string, real: typeof fetch): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    if ((init?.credentials ?? "same-origin") !== "omit" && url.origin === origin) headers.set("cookie", PAGE_COOKIE);
    return real(input, { ...init, headers });
  };
}

/** The handshake of the Engine.IO peer: no upgrade, and long ping times, so that no ping occurs in a case. */
const HANDSHAKE = '0{"sid":"c049","upgrades":[],"pingInterval":60000,"pingTimeout":60000,"maxPayload":1000000}';

/** One kind of request of the Fetch transport: the handshake, a poll or a post. */
export type RequestKind = "handshake" | "poll" | "post";

/** The kinds of the requests of the Fetch transport, in the order of the lines. */
const REQUEST_KINDS: readonly RequestKind[] = ["handshake", "poll", "post"];

/** This function gives the line of one request at the Engine.IO peer, with the cookie that the peer sees. */
export function cookieLine(kind: RequestKind, cookie: string | undefined): string {
  return cookie === undefined ? `${kind}: no cookie` : `${kind}: cookie ${cookie}`;
}

/**
 * This function starts an Engine.IO peer on HTTP and a socket of `engine.io-client` with the transport `Fetch`. The
 * socket runs on a page at the origin of the peer, and that page has a cookie. After the open, the socket
 * sends one message. The function gives the line of the handshake, of the first poll and of the first post.
 */
export async function cookieLines(withCredentials: boolean): Promise<string[]> {
  const seen = new Map<RequestKind, string>();
  const polls = new Set<ServerResponse>();
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const sid = new URL(request.url ?? "/", "http://peer.invalid").searchParams.get("sid");
    const kind: RequestKind = sid === null ? "handshake" : request.method === "POST" ? "post" : "poll";
    if (!seen.has(kind)) seen.set(kind, cookieLine(kind, request.headers.cookie));
    if (kind === "handshake") response.end(HANDSHAKE);
    // The peer holds each poll until the end of the case, because it sends no packet.
    else if (kind === "poll") polls.add(response);
    else void bodyOf(request).then(() => response.end("ok"));
  });
  const authority = await listen(server);
  const real = globalThis.fetch;
  globalThis.fetch = pageFetch(`http://${authority}`, real);
  const socket = new Socket(`http://${authority}`, { transports: [Fetch], withCredentials });
  socket.on("open", () => socket.send("c049"));
  try {
    await until("the handshake, a poll and a post at the peer", () => seen.size === REQUEST_KINDS.length, REPLY_MS);
    return REQUEST_KINDS.map((kind) => seen.get(kind) ?? `${kind}: none`);
  } finally {
    socket.close();
    globalThis.fetch = real;
    for (const poll of polls) poll.destroy();
    await closeServer(server);
  }
}

/** The lines of a correct client of the Engine.IO cases: each request has the cookie of the page. */
const cookieOk: readonly string[] = REQUEST_KINDS.map((kind) => cookieLine(kind, PAGE_COOKIE));

/**
 * The target `engine.io-client/fetch-cookie`. With `withCredentials: false`, the transport `Fetch` of `engine.io-client`
 * 6.6.8 gives `fetch()` the mode `omit`. Thus a page loses its same-origin cookies (F0025). The transport `XHR` sends
 * them, as the mode `same-origin` does. The control sets `withCredentials: true`, so the mode is `include`.
 */
export const engineIoFetchCookieTarget: ValueTarget = {
  id: "engine.io-client/fetch-cookie",
  package: "engine.io-client",
  version: "6.6.8",
  cases: [
    credentialCase({
      credential: "same-origin cookie",
      path: "fetch transport",
      what: "the Fetch transport with withCredentials true, on the origin of the page",
      bad: false,
      expected: cookieOk,
      run: () => cookieLines(true),
    }),
    credentialCase({
      credential: "same-origin cookie",
      path: "fetch transport",
      what: "the Fetch transport with withCredentials false, on the origin of the page",
      bad: true,
      expected: cookieOk,
      run: () => cookieLines(false),
    }),
  ],
};

/** Each target of C049, in the order of the report. */
export const credentialPathTargets: readonly ValueTarget[] = [realtimeJoinTokenTarget, engineIoFetchCookieTarget];
