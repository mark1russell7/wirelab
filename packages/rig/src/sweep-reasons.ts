/**
 * The reasons of the sweep. A reason tells why a pair of a package and a class has no target. A pair with no target and
 * no reason stays `open`, so the record shows the work that a new target can do.
 *
 * `excluded`: the class cannot occur in the package, because the package does not have the part that the class examines.
 * `waits`: the class can occur, but a probe needs a thing that the rig does not have. It is not a result.
 */

/** The state of a pair with a reason. */
export type ReasonState = "excluded" | "waits";

/** One reason. It covers each open pair of its classes and of the packages that it selects. */
export interface SweepReason {
  readonly state: ReasonState;
  /** The classes of the reason, or undefined for each class. */
  readonly classes?: readonly string[];
  /** The packages of the reason, by name. */
  readonly packages?: readonly string[];
  /** The protocols of the reason. It selects a package when each protocol of the package is in the list. */
  readonly protocols?: readonly string[];
  /** When it is `false`, the reason selects only the packages that the rig does not install. */
  readonly installed?: false;
  /** The fact that makes the reason true. */
  readonly why: string;
}

/** The clients with no reconnect and no retry in their published code. A test reads the code to make sure. */
export const NO_RETRY_CLIENTS: readonly string[] = ["@connectrpc/connect-node", "@connectrpc/connect-web", "@urql/core", "engine.io-client", "faye-websocket", "graphql-request", "sockjs-client", "websocket", "ws"];

/** The clients with no reconnect in their published code. A test reads the code to make sure. Some of them try a request again. */
export const NO_RECONNECT_CLIENTS: readonly string[] = ["@protobuf-ts/grpcweb-transport", "apache-arrow", "birpc", "ethers"];

/** The clients that export no codec of their wire format. A test reads the names of the exports. */
export const NO_CODEC_CLIENTS: readonly string[] = ["@aws-sdk/client-s3", "@connectrpc/connect-web", "@grpc/grpc-js", "@opentelemetry/exporter-trace-otlp-proto", "aws4fetch", "hls.js", "mqtt"];

/** The clients whose types declare each text slot of the wire as `string`. A test has one refused line for each of them. */
export const TYPED_TEXT_CLIENTS: readonly string[] = ["@aws-sdk/client-s3", "@connectrpc/connect-node", "@connectrpc/connect-web", "@grpc/grpc-js", "@protobuf-ts/grpcweb-transport", "tus-js-client"];

/** The reasons, in the order of their use. The first reason that covers a pair gives its state. */
export const SWEEP_REASONS: readonly SweepReason[] = [
  {
    state: "excluded",
    classes: ["C014"],
    packages: ["@connectrpc/connect-node", "@grpc/grpc-js", "@microsoft/signalr", "@stomp/stompjs", "@supabase/phoenix", "@supabase/realtime-js", "aws-amplify", "engine.io-client", "ethers", "graphql-ws", "mqtt", "phoenix", "pusher-js", "socket.io-client", "tus-js-client", "viem"],
    why: "The package has its own events and offers no class with the API of the WHATWG WebSocket.",
  },
  {
    state: "excluded",
    classes: ["C023"],
    packages: ["@aws-sdk/client-s3", "@bufbuild/protobuf", "@connectrpc/connect-node", "@connectrpc/connect-web", "@grpc/grpc-js", "@msgpack/msgpack", "@opentelemetry/exporter-trace-otlp-proto", "@protobuf-ts/grpcweb-transport", "aws4fetch", "bson", "dns-packet", "ethers", "protobufjs", "viem"],
    why: "Each message of the format is complete. No message refers to the state of an earlier message.",
  },
  {
    state: "excluded",
    classes: ["C030"],
    protocols: ["arrow-ipc", "birpc", "connect", "ethereum-json-rpc", "graphql-transport-ws", "grpc-web", "hls", "json-rpc-2", "phoenix-channels", "s3", "signalr", "sockjs", "stomp"],
    why: "No message of the protocol announces a limit of the peer.",
  },
  {
    state: "excluded",
    classes: ["C040"],
    protocols: ["connect", "doh", "engine-io", "ethereum-json-rpc", "grpc", "grpc-web", "hls", "json-rpc-2", "mqtt", "otlp-http", "phoenix-channels", "postgrest", "protobuf", "pusher", "s3", "signalr", "socket-io", "sockjs", "tus"],
    why: "The specification of the protocol has no legacy media type next to a preferred one, so it gives no weights for the Accept header.",
  },
  {
    state: "excluded",
    classes: ["C041", "C048", "C049"],
    packages: ["dns-packet"],
    why: "The package encodes and decodes messages. It makes no URL, no header and no request.",
  },
  {
    state: "excluded",
    classes: ["C012", "C045"],
    packages: NO_RETRY_CLIENTS,
    why: "The package has no reconnect and no retry. The app or a different package does them.",
  },
  {
    state: "excluded",
    classes: ["C011"],
    packages: ["engine.io-client", "ethers", "faye-websocket", "websocket", "ws"],
    why: "One object of the client has one connection in its life, so there is no old connection.",
  },
  {
    state: "excluded",
    classes: ["C034", "C049"],
    packages: ["birpc"],
    why: "The app gives the transport. The protocol has no status code, and the client has no option for credentials.",
  },
  {
    state: "excluded",
    classes: ["C054"],
    packages: ["dns-packet", "faye-websocket", "phoenix", "sockjs-client", "websocket", "ws"],
    why: "The package publishes no types.",
  },
  {
    state: "excluded",
    classes: ["C012"],
    packages: NO_RECONNECT_CLIENTS,
    why: "The package has no reconnect, so it carries no operation to a new connection.",
  },
  {
    state: "excluded",
    classes: ["C053"],
    packages: NO_CODEC_CLIENTS,
    why: "The package exports no function that reads or writes the bytes of its wire format at an offset.",
  },
  {
    state: "excluded",
    classes: ["C028"],
    packages: TYPED_TEXT_CLIENTS,
    why: "The types of the package declare each slot of the class as a string, so the type check refuses a structured value.",
  },
  {
    state: "excluded",
    classes: ["C028"],
    packages: ["sockjs-client"],
    why: "The function send() follows the WebSocket API, which converts each value to its text.",
  },
  {
    state: "excluded",
    classes: ["C009"],
    packages: ["faye-websocket", "websocket"],
    why: "The client takes no function of the app that gives a value to it: no provider, no callback of a call and no transport.",
  },
  {
    state: "excluded",
    classes: ["C016"],
    packages: ["hls.js"],
    why: "RFC 8216 permits the tag EXT-X-ENDLIST at each place of a playlist, so a line after it is correct.",
  },
  {
    state: "excluded",
    classes: ["C017"],
    packages: ["hls.js"],
    why: "A playlist is text with lines. It has no length prefix and no frame that a cut can end.",
  },
  {
    state: "excluded",
    classes: ["C024", "C028", "C035"],
    packages: ["hls.js"],
    why: "The package reads playlists and media. It writes no value of the app to the wire.",
  },
  {
    state: "waits",
    classes: ["C003"],
    packages: ["hls.js"],
    why: "The errors of the package come from its loaders and its players, and they need a browser with the Media Source API.",
  },
  {
    state: "excluded",
    classes: ["C016", "C017", "C032", "C033", "C034"],
    packages: ["aws4fetch"],
    why: "The package signs a request and gives the Response of fetch() to the app as it is. It reads no body and maps no status to a result.",
  },
  {
    state: "excluded",
    classes: ["C029"],
    packages: ["apache-arrow"],
    why: "The app gives columns and metadata of its own. The writer makes each field of a message that the format reserves.",
  },
  {
    state: "excluded",
    classes: ["C031", "C032", "C034"],
    packages: ["apache-arrow"],
    why: "The package reads and writes data that the app gives. It sends no request, so there is no reply to match and no code to map.",
  },
  {
    state: "excluded",
    classes: ["C031"],
    packages: ["@opentelemetry/exporter-trace-otlp-proto"],
    why: "Each export is one HTTP request with one response. HTTP matches the two, and the messages have no id.",
  },
  {
    state: "excluded",
    classes: ["C037"],
    packages: ["@opentelemetry/exporter-trace-otlp-proto", "dns-packet", "tus-js-client"],
    why: "The package decodes no text with escapes. It reads binary fields, numbers or a URL that it does not decode.",
  },
  {
    state: "excluded",
    classes: ["C041"],
    packages: ["@aws-sdk/client-s3", "@supabase/phoenix", "@supabase/realtime-js", "hls.js", "mqtt", "phoenix", "sockjs-client"],
    why: "The package merges no headers of the app with its own. It has no such option, or it hands the option to a different client.",
  },
  {
    state: "excluded",
    classes: ["C049"],
    packages: ["hls.js", "sockjs-client"],
    why: "The package takes no credentials. The app puts them in the URL or in a function that sets up the request.",
  },
  {
    state: "waits",
    classes: ["C055"],
    why: "The probe reads the test files of the source repository. The rig has the source of only the commits that a finding names.",
  },
  {
    state: "waits",
    installed: false,
    why: "The rig does not install the package. A target needs the package in the lockfile first.",
  },
];

/** The pair that a reason examines. */
export interface ReasonPair {
  readonly package: string;
  readonly class: string;
  readonly protocols: readonly string[];
  readonly installed: boolean;
}

/** This function tells if `reason` covers the pair. */
export function reasonCovers(reason: SweepReason, pair: ReasonPair): boolean {
  return (
    reason.classes?.includes(pair.class) !== false &&
    reason.packages?.includes(pair.package) !== false &&
    (reason.protocols === undefined || (pair.protocols.length > 0 && pair.protocols.every((one) => reason.protocols?.includes(one)))) &&
    (reason.installed === undefined || !pair.installed)
  );
}

/** This function gives the first reason of `reasons` that covers the pair, or undefined. */
export const reasonOf = (pair: ReasonPair, reasons: readonly SweepReason[] = SWEEP_REASONS): SweepReason | undefined => reasons.find((one) => reasonCovers(one, pair));
