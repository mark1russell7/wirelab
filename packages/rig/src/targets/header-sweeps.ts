/**
 * The sweeps on the fields that a client writes for each request: the Accept field (C040), the merge of two header lists
 * (C041), the values that come from a URL (C048) and the credentials of the app (C049).
 */
import { createRequire } from "node:module";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { fromBinary } from "@bufbuild/protobuf";
import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import { Client as GrpcClient, credentials, Metadata } from "@grpc/grpc-js";
import { AwsClient } from "aws4fetch";
import { Socket as EngineSocket } from "engine.io-client";
import { createClient as createGraphqlClient } from "graphql-ws";
import { M3U8Parser, PlaylistLevelType } from "hls.js";
import { connect as mqttConnect } from "mqtt";
import mqttPacket from "mqtt-packet";
import { Socket as PhoenixSocket } from "phoenix";
import { io } from "socket.io-client";
import { WebSocket as WsSocket } from "ws";
import { SPEC_ACCEPT } from "./accept-headers.ts";
import { amplifyCall } from "./adapter-http.ts";
import { ENGINE_OPEN, supabasePhoenix } from "./adapter-json-ws.ts";
import { startGrpcPeer } from "./adapter-length-prefixed.ts";
import { envelope, stringValue } from "./connect-web.ts";
import { fieldValues, jsonReply, QUERY, startRecorder, type PeerReply, type RecordedRequest } from "./http-callers.ts";
import { Pusher } from "./memory-pusher.ts";
import { onSockets, type Opened } from "./option-sweeps.ts";
import { suiteEntry, sweepTarget, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { tick, until, waitAtMost } from "./until.ts";

/** The time in ms in which a client opens a session or gets a reply. */
const OPEN_MS = 4_000;

/** The parts of `@apollo/client` that the cases use. */
interface Apollo {
  readonly ApolloClient: new (options: object) => { query(options: object): Promise<unknown> };
  readonly InMemoryCache: new () => object;
  readonly HttpLink: new (options: object) => object;
  readonly gql: (text: string) => object;
}

/** This function makes `call` on a peer with the reply `reply`, and reads the requests with `read`. */
async function requestsOf(reply: PeerReply | ((request: RecordedRequest) => PeerReply), call: (origin: string) => Promise<unknown>, read: (requests: readonly RecordedRequest[]) => readonly string[]): Promise<readonly string[]> {
  const peer = await startRecorder(reply);
  try {
    await call(peer.origin);
    return read(peer.requests);
  } finally {
    await peer.close();
  }
}

/** The reply to each GraphQL query. */
const GRAPHQL = jsonReply({ data: { a: 1 } });

/** This function sends one query of Apollo Client with the headers `headers`. */
function apolloQuery(uri: string, headers?: Readonly<Record<string, string>>): Promise<unknown> {
  const { ApolloClient, HttpLink, InMemoryCache, gql } = createRequire(suiteEntry)("@apollo/client") as Apollo;
  return new ApolloClient({ cache: new InMemoryCache(), link: new HttpLink({ uri, ...(headers === undefined ? {} : { headers }) }) }).query({ query: gql(QUERY), fetchPolicy: "no-cache" });
}

/** This function gives the Accept field of the first request with no space, because a space changes nothing in the field. */
const acceptOf = ([first]: readonly RecordedRequest[]): readonly string[] => [(first === undefined ? [] : fieldValues(first, "accept")).join(",").replaceAll(" ", "")];

/** The queries of the clients of C040. */
const queries: readonly (readonly [string, (origin: string, headers?: Readonly<Record<string, string>>) => Promise<unknown>])[] = [
  ["@apollo/client", apolloQuery],
  ["@aws-amplify/api-graphql", (base, headers) => amplifyCall({ base, ...(headers === undefined ? {} : { headers }) })],
];

/** The targets of C040: the Accept field of the first request equals the value of GraphQL over HTTP. */
export const acceptFieldTargets: readonly ValueTarget[] = queries.map(([name, query]) =>
  sweepTarget(name, "accept-field", [
    { dims: { client: "caller headers given", header: "Accept" }, detail: "control: the app gives the field", control: true, expected: [SPEC_ACCEPT.replaceAll(" ", "")], call: () => requestsOf(GRAPHQL, (origin) => query(origin, { accept: SPEC_ACCEPT }), acceptOf) },
    { dims: { client: "default", header: "Accept" }, detail: "the field of the client", expected: [SPEC_ACCEPT.replaceAll(" ", "")], call: () => requestsOf(GRAPHQL, (origin) => query(origin), acceptOf) },
  ]),
);

/** This function gives the count of the values of each header name in the last request that has a body, or in the last request. */
const countsOf =
  (...names: readonly string[]) =>
  (requests: readonly RecordedRequest[]): readonly string[] => {
    const request = requests.findLast(({ body }) => body !== "") ?? requests.at(-1);
    return names.map((name) => `${name} ${String(request === undefined ? 0 : fieldValues(request, name).length)}`);
  };

/** The options of a client of Engine.IO in the cases of the headers. */
interface PollingOptions {
  readonly transports: ["polling"];
  readonly extraHeaders?: Record<string, string>;
}

/** This function gives the replies of a peer of Engine.IO on HTTP polling: the open packet, then the packet `second` for each other GET. */
const pollingPeer =
  (second: string) =>
  ({ method, url }: RecordedRequest): PeerReply => ({ status: 200, headers: { "Content-Type": "text/plain" }, body: method === "POST" ? "ok" : url.includes("sid=") ? second : ENGINE_OPEN });

/** This function sends one message on HTTP polling with the headers `extraHeaders`, and reads the header names of the POST. */
const pollingPost = (second: string, open: (origin: string, options: PollingOptions) => () => void, extraHeaders?: Record<string, string>): Promise<readonly string[]> => {
  let posted = false;
  return requestsOf(
    (request) => {
      posted ||= request.method === "POST";
      return pollingPeer(second)(request);
    },
    async (origin) => {
      const close = open(origin, { transports: ["polling"], ...(extraHeaders === undefined ? {} : { extraHeaders }) });
      await until("the POST", () => posted, OPEN_MS);
      close();
    },
    (requests) => countsOf("accept", "content-type", "authorization")(requests.filter(({ method }) => method === "POST").slice(0, 1)),
  );
};

/** This function gives the target of one client on HTTP polling. */
const pollingTarget = (name: string, second: string, open: (origin: string, options: PollingOptions) => () => void): ValueTarget =>
  sweepTarget(name, "header-merge", [
    { dims: { headers: "plain object" }, detail: "control: the app gives no header", control: true, expected: ["accept 1", "content-type 1", "authorization 0"], call: () => pollingPost(second, open) },
    {
      dims: { headers: "plain object", name: "Authorization vs authorization" },
      detail: "the app gives accept, content-type and Authorization in another letter case",
      expected: ["accept 1", "content-type 1", "authorization 1"],
      call: () => pollingPost(second, open, { accept: "a/b", "content-type": "text/plain", Authorization: "Bearer a" }),
    },
  ]);

/** The frame that opens a session of the Pusher protocol. */
const PUSHER_OPEN = JSON.stringify({ event: "pusher:connection_established", data: '{"socket_id":"1.1","activity_timeout":120}' });

/** The options of Pusher for the peer at `origin`. */
const pusherOptions = (origin: string): { readonly cluster: string; readonly wsHost: string; readonly wsPort: number; readonly forceTLS: false; readonly enabledTransports: ["ws"]; readonly enableStats: false } => {
  const { hostname, port } = new URL(origin);
  return { cluster: "mt1", wsHost: hostname, wsPort: Number(port), forceTLS: false, enabledTransports: ["ws"], enableStats: false };
};

/** This function gives the header counts of the authorization of a private channel. */
const pusherAuthorization = (headers: Readonly<Record<string, string>>, own: Readonly<Record<string, string>> | undefined): Promise<readonly string[]> => {
  let asked = false;
  return requestsOf(
    () => {
      asked = true;
      return { status: 200, headers: {}, body: '{"auth":"rig-key:a"}' };
    },
    (endpoint) =>
      onSockets(async (origin) => {
        const client = new Pusher("rig-key", { ...pusherOptions(origin), channelAuthorization: { transport: "ajax", endpoint: `${endpoint}/auth`, headers, ...(own === undefined ? {} : { headersProvider: () => own }) } });
        client.subscribe("private-a");
        await until("the authorization", () => asked, OPEN_MS);
        client.disconnect();
      }, PUSHER_OPEN),
    countsOf("content-type", "authorization"),
  );
};

/** This function gives the values of the field x-rig of a gRPC call with `metadata`. */
async function grpcFields(metadata: Metadata): Promise<readonly string[]> {
  const peer = await startGrpcPeer(() => ({ body: envelope(0, stringValue("a")).bytes }));
  const client = new GrpcClient(peer.authority, credentials.createInsecure());
  try {
    await new Promise<void>((resolve, reject) => void client.makeUnaryRequest(UNARY, encode, decode, "x", metadata, (error) => (error === null ? resolve() : reject(error))));
    return [String(peer.calls[0]?.headers["x-rig"] ?? "none")];
  } finally {
    client.close();
    await peer.stop();
  }
}

/** The method of the gRPC cases. */
const UNARY = "/rig.Echo/Unary";

/** This function gives the bytes of a message of the gRPC cases. */
const encode = (text: string): Buffer => Buffer.from(stringValue(text));

/** This function reads a message of the gRPC cases. */
const decode = (bytes: Buffer): string => fromBinary(StringValueSchema, bytes).value;

/** This function gives metadata after `write`. */
const metadataOf = (write: (metadata: Metadata) => void): Metadata => {
  const metadata = new Metadata();
  write(metadata);
  return metadata;
};

/** The targets of C041: two letter cases of a header name are one name. */
export const headerMergeTargets: readonly ValueTarget[] = [
  sweepTarget("@grpc/grpc-js", "header-merge", [
    { dims: { headers: "plain object" }, detail: "control: one set", control: true, expected: ["1"], call: () => grpcFields(metadataOf((one) => one.set("x-rig", "1"))) },
    {
      dims: { headers: "plain object", name: "X-Trailer vs x-trailer" },
      detail: "a set of X-Rig and then a set of x-rig",
      expected: ["2"],
      call: () =>
        grpcFields(
          metadataOf((one) => {
            one.set("X-Rig", "1");
            one.set("x-rig", "2");
          }),
        ),
    },
    {
      dims: { headers: "plain object", name: "Prefer" },
      detail: "a merge of x-rig and X-Rig keeps the two values",
      expected: ["1, 2"],
      call: () => grpcFields(metadataOf((one) => void (one.set("x-rig", "1"), one.merge(metadataOf((other) => other.set("X-Rig", "2")))))),
    },
  ]),
  pollingTarget("engine.io-client", "6", (origin, options) => {
    const socket = new EngineSocket(origin, options);
    socket.on("open", () => socket.send("a"));
    return () => socket.close();
  }),
  pollingTarget("socket.io-client", "6", (origin, options) => {
    const socket = io(origin, { ...options, reconnection: false, forceNew: true });
    return () => void socket.disconnect();
  }),
  sweepTarget("pusher-js", "header-merge", [
    { dims: { headers: "plain object" }, detail: "control: the app gives one header", control: true, expected: ["content-type 1", "authorization 1"], call: () => pusherAuthorization({ authorization: "Bearer a" }, undefined) },
    { dims: { headers: "plain object", name: "Authorization vs authorization" }, detail: "the app gives content-type in another letter case", expected: ["content-type 1", "authorization 1"], call: () => pusherAuthorization({ authorization: "Bearer a", "content-type": "application/x-www-form-urlencoded" }, undefined) },
    { dims: { headers: "function", name: "Authorization vs authorization" }, detail: "the object gives Authorization, the function gives authorization", expected: ["content-type 1", "authorization 1"], call: () => pusherAuthorization({ Authorization: "Bearer a" }, { authorization: "Bearer b" }) },
  ]),
  sweepTarget("@aws-amplify/api-graphql", "header-merge", [
    { dims: { headers: "plain object" }, detail: "control: the app gives no header", control: true, expected: ["x-api-key 1", "content-type 1"], call: () => requestsOf(GRAPHQL, (base) => amplifyCall({ base }), countsOf("x-api-key", "content-type")) },
    { dims: { headers: "plain object", name: "Authorization vs authorization" }, detail: "the app gives x-api-key and content-type in another letter case", expected: ["x-api-key 1", "content-type 1"], call: () => requestsOf(GRAPHQL, (base) => amplifyCall({ base, headers: { "x-api-key": "own", "content-type": "application/json" } }), countsOf("x-api-key", "content-type")) },
  ]),
];

/** This function gives the authority that a peer gets for the target that `target` gives for its port. */
async function grpcAuthority(target: (port: string) => string): Promise<readonly string[]> {
  const peer = await startGrpcPeer(() => ({ body: envelope(0, stringValue("a")).bytes }));
  const port = peer.authority.split(":").at(-1) ?? "";
  const client = new GrpcClient(target(port), credentials.createInsecure());
  try {
    await new Promise<void>((resolve, reject) => void client.makeUnaryRequest(UNARY, encode, decode, "x", (error) => (error === null ? resolve() : reject(error))));
    return [String(peer.calls[0]?.headers[":authority"] ?? "none").replace(port, "port")];
  } finally {
    client.close();
    await peer.stop();
  }
}

/** The URL of the playlist of the cases. */
const PLAYLIST = "https://media.example/live/a/index.m3u8?token=1#top";

/**
 * This function gives the URL that a loader asks for the one segment `uri` of a playlist. The parser keeps a `..` above the
 * root as RFC 1808 does. The URL parse of the loader removes it, as RFC 3986 tells, so the request is the same.
 */
const segmentUrl = (uri: string): string => new URL(M3U8Parser.parseLevelPlaylist(`#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\n${uri}\n#EXT-X-ENDLIST\n`, PLAYLIST, 0, PlaylistLevelType.MAIN, 0, null).fragments[0]?.url ?? "none:").href;

/** This function gives the URL that Pusher opens with the path `wsPath`. */
const pusherUrl = (wsPath?: string): Promise<readonly string[]> =>
  onSockets(async (origin, opened) => {
    const client = new Pusher("rig-key", { ...pusherOptions(origin), ...(wsPath === undefined ? {} : { wsPath }) });
    await until("the handshake", () => opened.length > 0, OPEN_MS);
    client.disconnect();
    const { pathname, searchParams } = new URL(opened[0]?.url ?? "/", "http://rig.example");
    return [pathname, `protocol ${searchParams.get("protocol") ?? "none"}`];
  }, PUSHER_OPEN);

/** The targets of C048: a value that comes from a URL is the value of the parse of RFC 3986. */
export const urlValueTargets: readonly ValueTarget[] = [
  sweepTarget("@grpc/grpc-js", "url-values", [
    { dims: { derived: "scheme" }, detail: "control: 127.0.0.1 and a port", control: true, expected: ["127.0.0.1:port"], call: () => grpcAuthority((port) => `127.0.0.1:${port}`) },
    { dims: { derived: "scheme", url: "no scheme" }, detail: "a host name with no scheme", expected: ["localhost:port"], call: () => grpcAuthority((port) => `localhost:${port}`) },
    { dims: { derived: "scheme" }, detail: "the scheme dns with no authority part", expected: ["localhost:port"], call: () => grpcAuthority((port) => `dns:localhost:${port}`) },
    { dims: { derived: "scheme" }, detail: "the scheme dns with an empty authority part", expected: ["localhost:port"], call: () => grpcAuthority((port) => `dns:///localhost:${port}`) },
    { dims: { derived: "scheme", url: "failover server list" }, detail: "the scheme ipv4 with two addresses", expected: ["127.0.0.1:port"], call: () => grpcAuthority((port) => `ipv4:127.0.0.1:${port},127.0.0.1:${port}`) },
  ]),
  sweepTarget("hls.js", "url-values", [
    { dims: { derived: "query" }, detail: "control: a relative path", control: true, expected: [new URL("s.ts", PLAYLIST).href], call: () => Promise.resolve([segmentUrl("s.ts")]) },
    ...(["../s.ts", "../../../s.ts", "/s.ts", "//cdn.example/s.ts", "?part=2", "s.ts?a=1?b=2", "./s.ts?u=http://a/b/../c", "https://cdn.example/x/../s.ts", "a:b/s.ts"] as const).map(
      (uri): SweepCase => ({ dims: { derived: "query", ...(uri.includes("?b") ? { url: "second ? in query" } : {}) }, detail: `the segment "${uri}"`, expected: [new URL(uri, PLAYLIST).href], call: () => Promise.resolve([segmentUrl(uri)]) }),
    ),
  ]),
  sweepTarget("pusher-js", "url-values", [
    { dims: { derived: "query" }, detail: "control: no path", control: true, expected: ["/app/rig-key", "protocol 7"], call: () => pusherUrl() },
    { dims: { derived: "query" }, detail: "the path /rig", expected: ["/rig/app/rig-key", "protocol 7"], call: () => pusherUrl("/rig") },
  ]),
];

/** The token of the app. */
const TOKEN = "rig-token";

/** What a client of sockets sends as its credentials. */
interface SocketAuth {
  readonly package: string;
  /** The frame that the peer sends first. */
  readonly greet?: string;
  /** This function answers a frame. */
  readonly answer?: (frame: Buffer) => string | Uint8Array | undefined;
  /** This function opens a client on the peer at `origin`. */
  readonly open: (origin: string) => () => void;
  /** The function tells that a connection has its credentials. */
  readonly holds: (opened: Opened) => boolean;
  /** The function tells that the session of a connection is open, so that the peer can cut it. */
  readonly ready: (opened: Opened) => boolean;
}

/** This function tells that a frame of a connection has the text `text`. */
const inFrames =
  (text: string) =>
  ({ frames }: Opened): boolean =>
    frames.some((frame) => frame.text.includes(text));

/** The class `Socket` of the two Phoenix packages. */
type PhoenixClass = (typeof supabasePhoenix)["Socket"];

/** This function gives the credentials of one Phoenix package: a parameter of the URL. */
const phoenixAuth = (name: string, Socket: PhoenixClass): SocketAuth => ({
  package: name,
  open: (origin) => {
    const socket = new Socket(`${origin}/socket`, { transport: WsSocket, params: { token: TOKEN }, authToken: TOKEN, reconnectAfterMs: () => 20 } as object);
    socket.connect();
    return () => socket.disconnect();
  },
  // The option `authToken` goes in the list of the subprotocols, in Base64.
  holds: ({ url, headers }) => url.includes(`token=${TOKEN}`) && String(headers["sec-websocket-protocol"]).includes(btoa(TOKEN).replaceAll("=", "")),
  ready: () => true,
});

/** The clients of C049 with a connection for many calls. */
const socketAuths: readonly SocketAuth[] = [
  phoenixAuth("@supabase/phoenix", supabasePhoenix.Socket),
  phoenixAuth("phoenix", PhoenixSocket as unknown as PhoenixClass),
  {
    package: "graphql-ws",
    answer: (frame) => (frame.toString("utf8").includes("connection_init") ? '{"type":"connection_ack"}' : undefined),
    open: (url) => {
      const client = createGraphqlClient({ url, webSocketImpl: WsSocket, lazy: false, retryAttempts: 5, retryWait: () => Promise.resolve(), onNonLazyError: () => undefined, connectionParams: { token: TOKEN } });
      return () => void client.dispose();
    },
    holds: inFrames(TOKEN),
    ready: inFrames("connection_init"),
  },
  {
    package: "mqtt",
    answer: (frame) => (frame[0] === 0x10 ? mqttPacket.generate({ cmd: "connack", returnCode: 0, sessionPresent: false } as mqttPacket.Packet) : undefined),
    open: (origin) => {
      const client = mqttConnect(origin, { reconnectPeriod: 20, username: "rig", password: TOKEN });
      client.on("error", () => undefined);
      return () => void client.end(true);
    },
    holds: inFrames(TOKEN),
    ready: inFrames(TOKEN),
  },
  {
    package: "socket.io-client",
    greet: ENGINE_OPEN,
    answer: (frame) => (frame.toString("utf8").startsWith("40") ? '40{"sid":"rig"}' : undefined),
    open: (origin) => {
      const client = io(origin.replace("ws", "http"), { transports: ["websocket"], forceNew: true, reconnectionDelay: 20, reconnectionDelayMax: 20, auth: { token: TOKEN } });
      return () => void client.disconnect();
    },
    holds: inFrames(TOKEN),
    ready: inFrames("40"),
  },
];

/** This function gives which connections have the credentials. When `cut` is true, the peer cuts the first one and gets a second one. */
const connectionsWithAuth = ({ greet, answer, holds, open, ready }: SocketAuth, cut: boolean): Promise<readonly string[]> =>
  onSockets(
    async (origin, opened) => {
      const close = open(origin);
      const isReady = (index: number): boolean => {
        const one = opened[index];
        return one !== undefined && ready(one);
      };
      try {
        await until("the first connection", () => isReady(0), OPEN_MS);
        if (cut) {
          // The client gets the answer of the peer before the cut.
          await tick(50);
          opened[0]?.cut();
          await until("the second connection", () => isReady(1), OPEN_MS);
        }
        return opened.map((one, index) => `connection ${String(index)} ${holds(one) ? "has" : "does not have"} the credentials`);
      } finally {
        close();
      }
    },
    greet,
    answer,
  );

/** This function gives the two cases of a client that sends its credentials on each of its connections or requests. */
const authCases = (unit: string, path: string, run: (again: boolean) => Promise<readonly string[]>): readonly SweepCase[] => [
  { dims: { credential: "access token", path: "first join" }, detail: `control: one ${unit}`, control: true, expected: [`${unit} 0 has the credentials`], call: () => run(false) },
  { dims: { credential: "access token", path: "after reconnect" }, detail: path, expected: [`${unit} 0 has the credentials`, `${unit} 1 has the credentials`], call: () => run(true) },
];

/** This function gives which requests of `requests` have the credentials. */
const heldBy = <T>(requests: readonly T[], holds: (request: T) => boolean): readonly string[] => requests.map((one, index) => `request ${String(index)} ${holds(one) ? "has" : "does not have"} the credentials`);

/** This function gives the requests of an S3 call. The first of two requests gets the status 503 when `again` is true. */
function signedRequests(again: boolean, call: (origin: string) => Promise<unknown>): Promise<readonly string[]> {
  let count = 0;
  return requestsOf(
    () => {
      count += 1;
      return { status: again && count === 1 ? 503 : 200, headers: {}, body: "" };
    },
    call,
    (requests) => heldBy(requests, (request) => /^AWS4-HMAC-SHA256 Credential=id\/.* Signature=[0-9a-f]{64}$/.test(fieldValues(request, "authorization").join(",")) && fieldValues(request, "x-amz-security-token").join(",") === TOKEN),
  );
}

/** This function gives the attempts of a gRPC call with a token in its metadata. The first of two attempts fails when `again` is true. */
async function grpcAttempts(again: boolean): Promise<readonly string[]> {
  let count = 0;
  const peer = await startGrpcPeer(() => {
    count += 1;
    return again && count === 1 ? { headers: { "grpc-status": "14" }, trailers: null } : { body: envelope(0, stringValue("a")).bytes };
  });
  const policy = { methodConfig: [{ name: [{}], retryPolicy: { maxAttempts: 3, initialBackoff: "0.01s", maxBackoff: "0.01s", backoffMultiplier: 1, retryableStatusCodes: ["UNAVAILABLE"] } }] };
  const client = new GrpcClient(peer.authority, credentials.createInsecure(), { "grpc.service_config": JSON.stringify(policy) });
  try {
    await new Promise<void>((resolve, reject) => void client.makeUnaryRequest(UNARY, encode, decode, "x", metadataOf((one) => one.set("authorization", TOKEN)), (error) => (error === null ? resolve() : reject(error))));
    return heldBy(peer.calls, ({ headers }) => headers.authorization === TOKEN);
  } finally {
    client.close();
    await peer.stop();
  }
}

/** This function gives the authorizations of a private channel of Pusher. The peer cuts the connection one time when `again` is true. */
const pusherSubscriptions = (again: boolean): Promise<readonly string[]> => {
  let count = 0;
  return requestsOf(
    () => {
      count += 1;
      return { status: 200, headers: {}, body: '{"auth":"rig-key:a"}' };
    },
    (endpoint) =>
      onSockets(async (origin, opened) => {
        const client = new Pusher("rig-key", { ...pusherOptions(origin), channelAuthorization: { transport: "ajax", endpoint: `${endpoint}/auth`, headers: { authorization: TOKEN } } });
        client.subscribe("private-a");
        await until("the subscription", () => opened[0]?.frames.some(({ text }) => text.includes("rig-key:a")) === true, OPEN_MS);
        if (again) {
          opened[0]?.cut();
          await waitAtMost(() => count > 1, OPEN_MS);
        }
        client.disconnect();
      }, PUSHER_OPEN),
    (requests) => heldBy(requests, (request) => fieldValues(request, "authorization").join(",") === TOKEN),
  );
};

/** The keys of the S3 cases. */
const KEYS = { accessKeyId: "id", secretAccessKey: "secret", sessionToken: TOKEN };

/** The targets of C049: each request and each connection has the credentials of the app. */
export const credentialTargets: readonly ValueTarget[] = [
  sweepTarget("@aws-sdk/client-s3", "credentials", authCases("request", "a second attempt after the status 503", (again) => signedRequests(again, (endpoint) => new S3Client({ endpoint, forcePathStyle: true, region: "us-east-1", maxAttempts: 2, credentials: KEYS }).send(new GetObjectCommand({ Bucket: "rig", Key: "a" }))))),
  sweepTarget("aws4fetch", "credentials", authCases("request", "a second attempt after the status 503", (again) => signedRequests(again, (origin) => new AwsClient({ ...KEYS, service: "s3", region: "us-east-1", retries: 2, initRetryMs: 1 }).fetch(`${origin}/a`)))),
  sweepTarget("@grpc/grpc-js", "credentials", authCases("request", "a second attempt after the status 14", grpcAttempts)),
  sweepTarget("pusher-js", "credentials", authCases("request", "a second subscription after a cut", pusherSubscriptions)),
  ...socketAuths.map((auth) => sweepTarget(auth.package, "credentials", authCases("connection", "a second connection after a cut", (again) => connectionsWithAuth(auth, again)))),
];
