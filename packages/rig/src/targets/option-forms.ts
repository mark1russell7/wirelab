/**
 * The option targets of C042: one option of a call in two call forms. Each case gives the value of the reference. The
 * reference is the value that the other form of the call gives, or the value of the option of the caller.
 *
 * Each target has two forms. With `via` `memory`, the requests go to a `fetch` in memory, or no request starts. With
 * `via` `wire`, each case starts a peer on the route of `src/peer-route.ts`, and the client sends its requests to it.
 * Thus at the rung `container`, the requests go through the fault proxy.
 */
import type { ScriptedServer } from "@mark1russell7/rigor-testkit/http";
import { AwsClient } from "aws4fetch";
import { GraphQLClient, type RequestMiddleware, type ResponseMiddleware } from "graphql-request";
import PartySocket from "partysocket";
import { WebSocket } from "ws";
import { outcomeOf } from "../outcome.ts";
import { startPeer } from "../peer-route.ts";
import { openWsPeer } from "./escape-peer.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each call, in milliseconds. */
const LIMIT_MS = 5_000;

/** The form of a target: in memory, or with a peer on the route. */
export type OptionVia = "memory" | "wire";

/** The count of the connections that the peers of the wire cases accepted. */
let accepted = 0;

/** This function gives the count of the connections that the peers of the wire cases accepted since the start of the process. */
export function optionPeerConnections(): number {
  return accepted;
}

/** This function closes the scripted peer `peer`, and adds the count of its connections to `accepted`. */
async function closePeer(peer: ScriptedServer): Promise<void> {
  accepted += new Set(peer.requests.map((one) => one.connection)).size;
  await peer.close();
}

/** This function gives a case whose call gives its values, or throws. */
function caseOf(
  dims: Readonly<Record<string, string>>,
  detail: string,
  expected: readonly string[],
  call: () => Promise<readonly string[]> | readonly string[],
  control = false,
): ValueCase {
  return { dims, detail, ...(control ? { control: true } : {}), expected, run: () => outcomeOf(async () => call(), LIMIT_MS) };
}

/** The URL of the GraphQL server of the memory cases. The fetch in memory answers it, so no case opens a socket. */
const GRAPHQL_URL = "http://rig.invalid/graphql";

/** The path of the GraphQL peer of the wire cases. */
const GRAPHQL_PATH = "/graphql";

/** The mutation of the cases. A server that obeys GraphQL over HTTP accepts a mutation only with POST. */
const MUTATION = "mutation { x }";

/** The query with one variable of the `variables` cases. */
const QUERY = "query Q($a: Int) { x(a: $a) }";

/** The result of each operation of a reply. */
const RESULT = { data: { x: 1 } };

/**
 * This function gives a fetch in memory that writes the method of each request to `seen`. It makes a WHATWG `Request`
 * from the input first, as `fetch` does, so an init that `fetch` refuses throws here too. The reply is one result for
 * each operation of the body.
 */
function memoryFetch(seen: string[]): (url: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const request = new Request(url, init);
    seen.push(request.method);
    const body: unknown = request.method === "POST" ? JSON.parse(await request.text()) : null;
    const reply = Array.isArray(body) ? body.map(() => RESULT) : RESULT;
    return new Response(JSON.stringify(reply), { headers: { "content-type": "application/json" } });
  };
}

/** A GraphQL server of a case: its URL, its fetch, and the methods of the requests that it got. */
interface GraphqlEndpoint {
  readonly url: string;
  /** The fetch in memory, or undefined for the global `fetch`. */
  readonly fetch: ((url: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined;
  methods(): readonly string[];
  close(): Promise<void>;
}

/**
 * This function gives the GraphQL server of a case. With `via` `wire`, it is a scripted peer on the route. The peer
 * answers GET and POST with one result, or with a list of one result for a batch.
 */
async function graphqlEndpoint(via: OptionVia, batch: boolean): Promise<GraphqlEndpoint> {
  if (via === "memory") {
    const seen: string[] = [];
    return { url: GRAPHQL_URL, fetch: memoryFetch(seen), methods: () => seen, close: () => Promise.resolve() };
  }
  const reply = { status: 200, fields: { "content-type": "application/json" }, body: JSON.stringify(batch ? [RESULT] : RESULT) };
  const peer = await startPeer({ routes: [{ method: "GET", path: GRAPHQL_PATH, replies: [reply] }, { method: "POST", path: GRAPHQL_PATH, replies: [reply] }] });
  return { url: `${peer.url}${GRAPHQL_PATH}`, fetch: undefined, methods: () => peer.requests.map((one) => one.method), close: () => closePeer(peer) };
}

/** This function gives the values of the methods of the requests of a call: one line for each request. */
const methodLines = (seen: readonly string[]): readonly string[] => (seen.length === 0 ? ["no request"] : seen.map((one) => `method ${one}`));

/** This function gives the line of the variables that the response middleware gets. */
const variablesLine = (variables: unknown): string => `variables ${JSON.stringify(variables) ?? "undefined"}`;

/** The options of a client of the cases. */
interface GraphqlOptions {
  readonly method?: "GET" | "POST";
  readonly excludeOperationName?: boolean;
  readonly responseMiddleware?: ResponseMiddleware;
  readonly requestMiddleware?: RequestMiddleware;
}

/** This function gives a client of the cases for `endpoint`, with the options of the case. */
function graphqlClient(endpoint: GraphqlEndpoint, options: GraphqlOptions = {}): GraphQLClient {
  return new GraphQLClient(endpoint.url, { ...(endpoint.fetch === undefined ? {} : { fetch: endpoint.fetch }), ...options });
}

/** This function makes the call `call` on a client of the case, and gives the methods of its requests. */
async function methodsOf(via: OptionVia, batch: boolean, options: GraphqlOptions, call: (client: GraphQLClient) => Promise<unknown>): Promise<readonly string[]> {
  const endpoint = await graphqlEndpoint(via, batch);
  try {
    await call(graphqlClient(endpoint, options));
    return methodLines(endpoint.methods());
  } finally {
    await endpoint.close();
  }
}

/** This function makes a call with a response middleware and gives the line of the variables that the middleware got. */
async function middlewareVariables(via: OptionVia, call: (client: GraphQLClient) => Promise<unknown>): Promise<readonly string[]> {
  let got: unknown = "no call";
  const endpoint = await graphqlEndpoint(via, false);
  try {
    const client = graphqlClient(endpoint, {
      responseMiddleware: (_response, request) => {
        got = request.variables;
      },
    });
    await call(client);
    return [variablesLine(got)];
  } finally {
    await endpoint.close();
  }
}

/**
 * This function gives the target `graphql-request/option-forms`. A mutation goes with POST in each call form, also with
 * the method GET of the client. The response middleware gets the variables of the call in each call form.
 */
export function graphqlRequestTarget(via: OptionVia): ValueTarget {
  return {
    id: "graphql-request/option-forms",
    package: "graphql-request",
    version: "7.4.0",
    cases: [
      caseOf({ form: "positional args", option: "method" }, "method | request() of a mutation, method GET", ["method POST"], () =>
        methodsOf(via, false, { method: "GET" }, (client) => client.request(MUTATION)), true),
      caseOf({ form: "positional args", option: "method" }, "method | request() of a mutation, method GET, excludeOperationName", ["method POST"], () =>
        methodsOf(via, false, { method: "GET", excludeOperationName: true }, (client) => client.request(MUTATION))),
      caseOf({ form: "batch", option: "method" }, "method | batchRequests() of a mutation, method POST", ["method POST"], () =>
        methodsOf(via, true, {}, (client) => client.batchRequests([{ document: MUTATION }])), true),
      caseOf({ form: "batch", option: "method" }, "method | batchRequests() of a mutation, method GET", ["method POST"], () =>
        methodsOf(via, true, { method: "GET" }, (client) => client.batchRequests([{ document: MUTATION }]))),
      caseOf({ form: "options object", option: "variables" }, "variables | request() with an options object", [variablesLine({ a: 1 })], () =>
        middlewareVariables(via, (client) => client.request({ document: QUERY, variables: { a: 1 } })), true),
      caseOf({ form: "positional args", option: "variables" }, "variables | rawRequest() with positional args", [variablesLine({ a: 1 })], () =>
        middlewareVariables(via, (client) => client.rawRequest(QUERY, { a: 1 })), true),
      caseOf({ form: "options object", option: "variables" }, "variables | rawRequest() with an options object", [variablesLine({ a: 1 })], () =>
        middlewareVariables(via, (client) => client.rawRequest({ query: QUERY, variables: { a: 1 } }))),
    ],
  };
}

/** The target `graphql-request/option-forms` with a fetch in memory. */
export const graphqlRequestOptionsTarget: ValueTarget = graphqlRequestTarget("memory");

/** The object URL of the memory cases of `aws4fetch`. `sign` makes no request, so no memory case opens a socket. */
const OBJECT_URL = "https://rig-bucket.s3.us-east-1.amazonaws.com/key";

/** The path of the object at a peer of the wire cases. */
const OBJECT_PATH = "/key";

/** The path of the redirect of a peer of the wire cases. */
const MOVED_PATH = "/moved";

/** This function gives a client of the cases. The keys are the example keys of the AWS documents. */
const awsClient = (): AwsClient => new AwsClient({ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", service: "s3", region: "us-east-1" });

/** A signing of a case: it signs a request for the object URL `url`, with the signal `signal` when the case has one. */
type Signing = (url: string, signal: AbortSignal) => Promise<Request>;

/**
 * This function starts a scripted peer on the route for the object of the `aws4fetch` cases. It gives the peer to
 * `use`, and closes it at the end. With `redirect`, the object answers with the status 302 to `MOVED_PATH`.
 */
async function withObjectPeer(redirect: boolean, use: (peer: ScriptedServer) => Promise<readonly string[]>): Promise<readonly string[]> {
  const ok = { status: 200, fields: { "content-type": "text/plain" }, body: "ok" };
  const first = redirect ? { status: 302, fields: { location: MOVED_PATH } } : ok;
  const peer = await startPeer({
    routes: [
      { method: "GET", path: OBJECT_PATH, replies: [first] },
      // A reply to HEAD has no body.
      { method: "HEAD", path: OBJECT_PATH, replies: [{ status: 200 }] },
      { method: "GET", path: MOVED_PATH, replies: [ok] },
    ],
  });
  try {
    return await use(peer);
  } finally {
    await closePeer(peer);
  }
}

/** This function sends the signed request `signed`, and reads its body to the end. */
async function send(signed: Request): Promise<Response> {
  const response = await fetch(signed);
  await response.arrayBuffer();
  return response;
}

/** This function gives the method line of the signing `sign`. With `via` `wire`, the method is the method that the peer got. */
async function methodLine(via: OptionVia, sign: Signing): Promise<readonly string[]> {
  if (via === "memory") return [`method ${(await sign(OBJECT_URL, new AbortController().signal)).method}`];
  return withObjectPeer(false, async (peer) => {
    await send(await sign(`${peer.url}${OBJECT_PATH}`, new AbortController().signal));
    return [`method ${peer.requests[0]?.method ?? "none"}`];
  });
}

/**
 * This function gives the redirect line of the signing `sign`. With `via` `wire`, the object of the peer redirects. The
 * line is `redirect manual` when the client does not request the target of the redirect.
 */
async function redirectLine(via: OptionVia, sign: Signing): Promise<readonly string[]> {
  if (via === "memory") return [`redirect ${(await sign(OBJECT_URL, new AbortController().signal)).redirect}`];
  return withObjectPeer(true, async (peer) => {
    await send(await sign(`${peer.url}${OBJECT_PATH}`, new AbortController().signal));
    const moved = peer.requests.filter((one) => one.target === MOVED_PATH).length;
    return [moved === 0 ? "redirect manual" : "redirect follow"];
  });
}

/**
 * This function signs a request with a signal, aborts the signal, and gives the line of the signal. With `via` `wire`,
 * the client then sends the signed request to the peer. The line is `aborted true` when the send fails with an
 * `AbortError` and the peer got no request.
 */
async function abortLine(via: OptionVia, sign: Signing): Promise<readonly string[]> {
  const controller = new AbortController();
  if (via === "memory") {
    const signed = await sign(OBJECT_URL, controller.signal);
    controller.abort();
    return [`aborted ${String(signed.signal.aborted)}`];
  }
  return withObjectPeer(false, async (peer) => {
    const signed = await sign(`${peer.url}${OBJECT_PATH}`, controller.signal);
    controller.abort();
    const error = await send(signed).then(
      () => "none",
      (thrown: unknown) => (thrown instanceof Error ? thrown.name : "other"),
    );
    return [error === "AbortError" && peer.requests.length === 0 ? "aborted true" : `aborted false, error ${error}, requests ${String(peer.requests.length)}`];
  });
}

/**
 * This function gives the target `aws4fetch/sign`. A `Request` input gives the request of a URL with the same init: the
 * same method, the same redirect mode and the same signal.
 */
export function aws4fetchTarget(via: OptionVia): ValueTarget {
  return {
    id: "aws4fetch/sign",
    package: "aws4fetch",
    version: "1.0.20",
    cases: [
      ...(["GET", "HEAD"] as const).flatMap((method) => [
        caseOf({ form: "options object", option: "method" }, `method | a URL and an init, ${method} with Content-Type`, [`method ${method}`], () =>
          methodLine(via, (url) => awsClient().sign(url, { method, headers: { "content-type": "text/plain" } })), true),
        caseOf({ form: "Request input", option: "method" }, `method | a Request, ${method} with no Content-Type`, [`method ${method}`], () =>
          methodLine(via, (url) => awsClient().sign(new Request(url, { method }))), true),
        caseOf({ form: "Request input", option: "method" }, `method | a Request, ${method} with Content-Type`, [`method ${method}`], () =>
          methodLine(via, (url) => awsClient().sign(new Request(url, { method, headers: { "content-type": "text/plain" } })))),
      ]),
      caseOf({ form: "options object", option: "redirect" }, "redirect | a URL and an init, redirect manual", ["redirect manual"], () =>
        redirectLine(via, (url) => awsClient().sign(url, { redirect: "manual" })), true),
      caseOf({ form: "Request input", option: "redirect" }, "redirect | a Request, redirect manual", ["redirect manual"], () =>
        redirectLine(via, (url) => awsClient().sign(new Request(url, { redirect: "manual" })))),
      caseOf({ form: "options object", option: "signal" }, "signal | a URL and an init, abort after sign", ["aborted true"], () =>
        abortLine(via, (url, signal) => awsClient().sign(url, { signal })), true),
      caseOf({ form: "Request input", option: "signal" }, "signal | a Request, abort after sign", ["aborted true"], () =>
        abortLine(via, (url, signal) => awsClient().sign(new Request(url, { signal })))),
    ],
  };
}

/** The target `aws4fetch/sign` in memory. */
export const aws4fetchSignTarget: ValueTarget = aws4fetchTarget("memory");

/** The host of the memory cases of `partysocket`. Each socket starts closed, so no memory case opens a socket. */
const PARTY_HOST = "rig.invalid";

/** The options of a socket of the `partysocket` cases. */
interface PartyOptions {
  readonly room: string;
  readonly path?: string;
  readonly id?: string;
  readonly party?: string;
}

/** This function makes a closed socket, gives it to `use`, and closes it at the end. */
function withSocket(options: PartyOptions, use: (socket: PartySocket) => readonly string[]): readonly string[] {
  const socket = new PartySocket({ host: PARTY_HOST, startClosed: true, ...options });
  try {
    return use(socket);
  } finally {
    socket.close();
  }
}

/** This function gives the room URL of a socket that the constructor makes with `options`. */
const roomUrlOf = (options: PartyOptions): string => withSocket(options, (socket) => [socket.roomUrl])[0] ?? "none";

/** The connection of a socket to a peer: the target of its upgrade request, and the id of the socket before the change. */
interface PartyConnection {
  readonly target: URL;
  readonly before: string;
}

/**
 * This function makes a closed socket for a WebSocket peer on the route, changes it with `change`, and connects it. It
 * gives the target of the upgrade request that the peer got. A throw of `change` ends the case before a connection.
 */
async function connectParty(options: PartyOptions, change: (socket: PartySocket) => void): Promise<PartyConnection> {
  let got: (target: string) => void = () => undefined;
  const upgrade = new Promise<string>((resolve) => {
    got = resolve;
  });
  const peer = await openWsPeer((_socket, request) => {
    accepted += 1;
    got(request.url ?? "");
  });
  const socket = new PartySocket({ host: peer.authority, protocol: "ws", startClosed: true, maxRetries: 0, WebSocket, ...options });
  try {
    const before = socket.id;
    change(socket);
    socket.reconnect();
    return { target: new URL(await upgrade, "ws://peer.invalid"), before };
  } finally {
    socket.close();
    await peer.close();
  }
}

/** This function gives the URL line of a socket after `change`. With `via` `wire`, it is the path of the upgrade request. */
async function urlLine(via: OptionVia, options: PartyOptions, change: (socket: PartySocket) => void): Promise<readonly string[]> {
  if (via === "memory") {
    return withSocket(options, (socket) => {
      change(socket);
      return [`url ${socket.roomUrl}`];
    });
  }
  const { target } = await connectParty(options, change);
  return [`path ${target.pathname}`];
}

/** This function gives the id line of a socket after `change`. With `via` `wire`, the id is the `_pk` of the upgrade request. */
async function idLine(via: OptionVia, options: PartyOptions, change: (socket: PartySocket) => void): Promise<readonly string[]> {
  if (via === "memory") {
    return withSocket(options, (socket) => {
      const before = socket.id;
      change(socket);
      return [socket.id === before ? "id kept" : "a new id"];
    });
  }
  const { target, before } = await connectParty(options, change);
  return [target.searchParams.get("_pk") === before ? "id kept" : "a new id"];
}

/** This function gives the reference of a URL case: the room URL in memory, or its path on the wire. */
const urlReference = (via: OptionVia, options: PartyOptions): readonly string[] => [via === "memory" ? `url ${roomUrlOf(options)}` : `path ${new URL(roomUrlOf(options)).pathname}`];

/**
 * This function gives the target `partysocket/update-properties`. After `updateProperties`, a socket has the room URL
 * of a socket that the constructor makes with the merged options, and it keeps its id.
 */
export function partysocketTarget(via: OptionVia): ValueTarget {
  return {
    id: "partysocket/update-properties",
    package: "partysocket",
    version: "1.3.0",
    cases: [
      caseOf({ form: "updateProperties", option: "path" }, "path | made with no path, new room", urlReference(via, { room: "b" }), () =>
        urlLine(via, { room: "a" }, (socket) => socket.updateProperties({ room: "b" })), true),
      caseOf({ form: "updateProperties", option: "path" }, "path | made with a path, new room and the same path", urlReference(via, { room: "b", path: "x" }), () =>
        urlLine(via, { room: "a", path: "x" }, (socket) => socket.updateProperties({ room: "b", path: "x" })), true),
      caseOf({ form: "updateProperties", option: "path" }, "path | made with a path, new room", urlReference(via, { room: "b", path: "x" }), () =>
        urlLine(via, { room: "a", path: "x" }, (socket) => socket.updateProperties({ room: "b" }))),
      caseOf({ form: "updateProperties" }, "merge | one call, new party", urlReference(via, { room: "a", party: "p2" }), () =>
        urlLine(via, { room: "a" }, (socket) => socket.updateProperties({ party: "p2" })), true),
      caseOf({ form: "updateProperties" }, "merge | new party, then new room", urlReference(via, { room: "b", party: "p2" }), () =>
        urlLine(via, { room: "a" }, (socket) => {
          socket.updateProperties({ party: "p2" });
          socket.updateProperties({ room: "b" });
        })),
      caseOf({ form: "updateProperties", option: "id" }, "id | made with an id, new room", ["id kept"], () =>
        idLine(via, { room: "a", id: "k1" }, (socket) => socket.updateProperties({ room: "b" })), true),
      caseOf({ form: "updateProperties", option: "id" }, "id | made with no id, new room", ["id kept"], () =>
        idLine(via, { room: "a" }, (socket) => socket.updateProperties({ room: "b" }))),
    ],
  };
}

/** The target `partysocket/update-properties` with closed sockets. */
export const partysocketUpdateTarget: ValueTarget = partysocketTarget("memory");

/** Each target of C042, in the order of the report. */
export const optionFormTargets: readonly ValueTarget[] = [graphqlRequestOptionsTarget, aws4fetchSignTarget, partysocketUpdateTarget];
