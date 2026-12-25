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
export const NO_RETRY_CLIENTS: readonly string[] = ["@connectrpc/connect-web", "@urql/core", "engine.io-client", "websocket", "ws"];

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
    packages: ["@bufbuild/protobuf", "@msgpack/msgpack", "@opentelemetry/exporter-trace-otlp-proto", "aws4fetch", "bson", "dns-packet", "ethers", "protobufjs", "viem"],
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
    packages: ["websocket", "ws"],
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
