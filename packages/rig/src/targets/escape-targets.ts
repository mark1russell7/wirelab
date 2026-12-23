/** The targets of the probe of C008. Each target names the module of its scenarios. A worker loads the module for each case. */
import type { EscapeTarget } from "./target.ts";

/** This function gives the URL of a module of scenarios in this folder. */
const moduleOf = (file: string): string => new URL(`./${file}`, import.meta.url).href;

/** The cases of the IPC transport of viem. The release with the fix has the same cases. */
const viemCases: EscapeTarget["cases"] = [
  { input: "frame that is not JSON", phase: "open", transport: "ipc", control: true, detail: "a valid reply of eth_chainId", scenario: "base-valid" },
  { input: "frame that is not JSON", phase: "open", transport: "ipc", detail: "a reply of eth_chainId that is JSON with no value", scenario: "base-cut" },
];

/**
 * The cases of the URL storage of `tus-js-client`. Each way to start an upload saves its URL in the URL storage once.
 * The three ways are a creation request, the HEAD request of a known URL, and the creation of two partial uploads.
 */
const tusCases = (release: "base" | "next"): EscapeTarget["cases"] =>
  (
    [
      ["create", "a creation request"],
      ["resume", "a resume of a known URL"],
      ["parallel", "two partial uploads"],
    ] as const
  ).flatMap(([start, text]) => [
    { input: "storage rejects", phase: "handshake", transport: "http", control: true, detail: `an upload that starts with ${text}, and a URL storage that saves it`, scenario: `${release}-${start}-saves` },
    { input: "storage rejects", phase: "handshake", transport: "http", detail: `an upload that starts with ${text}, and a URL storage that rejects`, scenario: `${release}-${start}-storage-rejects` },
  ]);

/**
 * The cases of a stream call of `@connectrpc/connect-web`. The controls are a valid stream with a late first read, and each
 * failed call with a read at once.
 */
const connectStreamCases: EscapeTarget["cases"] = (
  [
    ["connect", "Connect"],
    ["grpc-web", "gRPC-web"],
  ] as const
).flatMap(([protocol, name]) => [
  { input: "setup promise rejects", phase: "handshake", transport: "fetch", control: true, detail: `a ${name} stream call that gets a valid stream, with a late first read`, scenario: `${protocol}-valid-read-late` },
  ...(
    [
      ["http-503", "HTTP 503"],
      ["no-response", "no response"],
    ] as const
  ).flatMap(([reply, text]) => [
    { input: "setup promise rejects", phase: "handshake", transport: "fetch", control: true, detail: `a ${name} stream call that gets ${text}, with a read at once`, scenario: `${protocol}-${reply}-read-at-once` },
    { input: "setup promise rejects", phase: "handshake", transport: "fetch", detail: `a ${name} stream call that gets ${text} before the first read`, scenario: `${protocol}-${reply}-read-late` },
  ]),
]);

/** The targets of the probe of C008, in order. */
export const escapeTargets: readonly EscapeTarget[] = [
  {
    id: "realtime-js/socket",
    package: "@supabase/realtime-js",
    version: "2.119.2",
    module: moduleOf("escape-realtime-js.ts"),
    cases: [
      { input: "unknown binary kind", phase: "open", transport: "websocket", control: true, detail: "a binary user broadcast of kind 4, which the client knows", scenario: "binary-kind-4" },
      { input: "unknown binary kind", phase: "open", transport: "websocket", detail: "a binary frame of kind 9, which the client does not know", scenario: "binary-kind-unknown" },
      { input: "frame that is not JSON", phase: "open", transport: "websocket", detail: "a text frame that is not JSON", scenario: "text-not-json" },
    ],
  },
  {
    id: "engine.io-client/handshake",
    package: "engine.io-client",
    version: "6.6.8",
    module: moduleOf("escape-engine-io-client.ts"),
    cases: [
      { input: "malformed open packet", phase: "handshake", transport: "websocket", control: true, detail: "a valid open packet on the WebSocket transport", scenario: "ws-open-valid" },
      { input: "malformed open packet", phase: "handshake", transport: "websocket", detail: "an open packet that is not JSON", scenario: "ws-open-not-json" },
      { input: "malformed open packet", phase: "handshake", transport: "websocket", detail: "an open packet with the JSON value null", scenario: "ws-open-null" },
      { input: "body read fails", phase: "handshake", transport: "fetch", control: true, detail: "a valid open packet on the Fetch transport", scenario: "fetch-open-valid" },
      { input: "body read fails", phase: "handshake", transport: "fetch", detail: "a poll response whose body stops before its length", scenario: "fetch-body-cut" },
    ],
  },
  {
    id: "engine.io-client/webtransport-streams",
    package: "engine.io-client",
    version: "6.6.8",
    module: moduleOf("escape-engine-io-client-webtransport.ts"),
    cases: [
      { input: "setup promise rejects", phase: "handshake", transport: "webtransport", control: true, detail: "a session whose peer gives a valid open packet", scenario: "wt-open-valid" },
      { input: "setup promise rejects", phase: "handshake", transport: "webtransport", detail: "a session that the peer refuses", scenario: "wt-session-refused" },
      { input: "setup promise rejects", phase: "handshake", transport: "webtransport", detail: "a session that ends before the client has its stream", scenario: "wt-session-lost-before-stream" },
      { input: "write rejects", phase: "handshake", transport: "webtransport", detail: "a stream that the peer stops before the open packet", scenario: "wt-stream-stopped-at-open" },
      { input: "write rejects", phase: "open", transport: "webtransport", control: true, detail: "a message on an open stream", scenario: "wt-message-valid" },
      { input: "write rejects", phase: "open", transport: "webtransport", detail: "a message on a stream that the peer stopped", scenario: "wt-stream-stopped-after-open" },
    ],
  },
  {
    id: "pusher-js/socket",
    package: "pusher-js",
    version: "8.6.0",
    module: moduleOf("escape-pusher-js.ts"),
    cases: [
      { input: "JSON of a wrong shape", phase: "handshake", transport: "websocket", control: true, detail: "a pusher:error with the code 4001", scenario: "error-code-4001" },
      { input: "JSON of a wrong shape", phase: "handshake", transport: "websocket", detail: "a pusher:error with the code null", scenario: "error-code-null" },
      { input: "frame that is not JSON", phase: "open", transport: "websocket", control: true, detail: "a presence channel_data that is JSON", scenario: "presence-valid" },
      { input: "frame that is not JSON", phase: "open", transport: "websocket", detail: "a presence channel_data that is not JSON", scenario: "presence-not-json" },
    ],
  },
  {
    id: "partysocket/url-provider",
    package: "partysocket",
    version: "1.3.0",
    module: moduleOf("escape-partysocket.ts"),
    cases: [
      { input: "setup promise rejects", phase: "handshake", transport: "websocket", control: true, detail: "a URL provider that rejects with an Error", scenario: "provider-rejects-error" },
      { input: "setup promise rejects", phase: "handshake", transport: "websocket", detail: "a URL provider that rejects with undefined", scenario: "provider-rejects-undefined" },
      { input: "setup promise rejects", phase: "handshake", transport: "websocket", detail: "a URL provider that rejects with null", scenario: "provider-rejects-null" },
    ],
  },
  { id: "viem/ipc", package: "viem", version: "2.58.0", module: moduleOf("escape-viem.ts"), cases: viemCases },
  {
    id: "viem-fixed/ipc",
    package: "viem",
    version: "2.58.1",
    module: moduleOf("escape-viem.ts"),
    cases: viemCases.map((one) => ({ ...one, scenario: one.scenario.replace("base-", "fixed-") })),
  },
  {
    id: "ethers/websocket",
    package: "ethers",
    version: "6.17.0",
    module: moduleOf("escape-ethers.ts"),
    cases: [
      { input: "JSON of a wrong shape", phase: "open", transport: "websocket", control: true, detail: "a reply with an id of no request", scenario: "reply-unknown-id" },
      { input: "frame that is not JSON", phase: "open", transport: "websocket", detail: "a frame that is not JSON", scenario: "frame-not-json" },
      { input: "JSON of a wrong shape", phase: "stream", transport: "websocket", control: true, detail: "an eth_subscription message with the block of a subscription", scenario: "subscription-valid" },
      { input: "JSON of a wrong shape", phase: "stream", transport: "websocket", detail: "an eth_subscription message with no params", scenario: "subscription-no-params" },
    ],
  },
  { id: "tus-js-client/url-storage", package: "tus-js-client", version: "4.3.1", module: moduleOf("escape-tus-js-client.ts"), cases: tusCases("base") },
  { id: "tus-js-client-next/url-storage", package: "tus-js-client", version: "5.0.0-pre3", module: moduleOf("escape-tus-js-client.ts"), cases: tusCases("next") },
  { id: "connect-web/stream-call", package: "@connectrpc/connect-web", version: "2.3.0", module: moduleOf("escape-connect-web.ts"), cases: connectStreamCases },
];
