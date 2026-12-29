/**
 * The targets of `@protobuf-ts/grpcweb-transport`: a gRPC-web unary call and a gRPC-web server stream. The scripted
 * server of `@mark1russell7/rigor-testkit` sends the bytes of a probe as the body of one HTTP response. `startScriptPeer` sets
 * the route of the rung: direct, or through a fault proxy in a container. The target gives the outcome of the call. Its code has the form of a Connect code name. Thus the judges of the reply probes compare
 * the codes of all targets.
 */
import { GrpcWebFetchTransport } from "@protobuf-ts/grpcweb-transport";
import { MessageType, ScalarType } from "@protobuf-ts/runtime";
import type { MethodInfo, RpcMetadata, ServiceInfo } from "@protobuf-ts/runtime-rpc";
import type { ScriptedReply } from "@mark1russell7/rigor-testkit/http";
import { outcomeOf, type Outcome } from "../outcome.ts";
import { startScriptPeer } from "../peer-route.ts";
import { callerSignal } from "./caller-signal.ts";
import type { CallKind, CallOptions, ReplyTarget } from "./target.ts";

/** The package and the version of the targets. The version is the version that the workspace installs. */
export const PROTOBUF_TS_GRPCWEB = { package: "@protobuf-ts/grpcweb-transport", version: "2.11.1" } as const;

/** The time limit in ms of one call. */
const limitMs = 5_000;

/** The message `google.protobuf.StringValue`, as a message type of `protobuf-ts`. */
const StringValue = new MessageType<{ value: string }>("google.protobuf.StringValue", [{ no: 1, name: "value", kind: "scalar", T: ScalarType.STRING }]);

/** The service `test.Svc` of the targets, with the same methods as the targets of `@connectrpc/connect-web`. */
const service: ServiceInfo = { typeName: "test.Svc", methods: [], options: {} };

/** This function gives the method `name` of `test.Svc`. */
function methodOf(name: string, serverStreaming: boolean): MethodInfo<{ value: string }, { value: string }> {
  return { service, name, localName: name.toLowerCase(), serverStreaming, clientStreaming: false, idempotency: undefined, I: StringValue, O: StringValue, options: {} };
}

/** The unary method of `test.Svc`: `Unary(StringValue) returns (StringValue)`. */
export const unaryMethod: MethodInfo<{ value: string }, { value: string }> = methodOf("Unary", false);
const streamMethod = methodOf("Stream", true);
(service as { methods: MethodInfo[] }).methods = [unaryMethod, streamMethod];

/** The codes of `protobuf-ts` whose Connect name is not the camel case of the name. */
const CODE_ALIASES: Readonly<Record<string, string>> = { CANCELLED: "Canceled" };

/**
 * This function gives the Connect name of a code name of `protobuf-ts`, for example `PermissionDenied` for
 * `PERMISSION_DENIED`. A value that is not a code name gives its type and the start of its text, so a report shows it.
 */
export function connectCodeName(code: unknown): string {
  if (typeof code !== "string" || !/^[A-Z]+(?:_[A-Z]+)*$/.test(code)) return `not a code (${typeof code}): ${String(code).slice(0, 40)}`;
  return (
    CODE_ALIASES[code] ??
    code
      .split("_")
      .map((part) => part.charAt(0) + part.slice(1).toLowerCase())
      .join("")
  );
}

/** This function gives the trailers of `protobuf-ts` as pairs. A name with more values gives a pair for each value. */
function trailerPairs(metadata: RpcMetadata): (readonly [string, string])[] {
  return Object.entries(metadata).flatMap(([name, value]) => (typeof value === "string" ? [value] : value).map((one) => [name, one] as const));
}

/**
 * This function makes one call of `kind` to a scripted server that answers with `reply`. It gives the values and the
 * trailers that the caller got, or the error of the call. The call uses the options `call` of the caller: `timeoutMs`
 * goes to the option `timeout` of `RpcOptions`.
 */
async function callWith(kind: CallKind, reply: ScriptedReply, call?: CallOptions): Promise<Outcome> {
  const path = kind === "stream" ? "/test.Svc/Stream" : "/test.Svc/Unary";
  const server = await startScriptPeer({ routes: [{ method: "POST", path, replies: [reply] }] });
  try {
    const transport = new GrpcWebFetchTransport({ baseUrl: server.url, format: "binary" });
    return await outcomeOf(
      async (limit) => {
        const caller = callerSignal(limit, call);
        const abort = caller.signal;
        const timeout = call?.timeoutMs;
        // A call of the transport takes the options after the merge with the options of the transport, as `stackIntercept` does.
        const options = transport.mergeOptions(timeout === undefined ? { abort } : { abort, timeout });
        const values: string[] = [];
        try {
          if (kind === "unary") {
            const made = transport.unary(unaryMethod, { value: "x" }, options);
            values.push((await made.response).value);
            return { values, trailers: trailerPairs(await made.trailers) };
          }
          const made = transport.serverStreaming(streamMethod, { value: "x" }, options);
          for await (const one of made.responses) values.push(one.value);
          return { values, trailers: trailerPairs(await made.trailers) };
        } finally {
          caller.stop();
        }
      },
      limitMs,
      connectCodeName,
    );
  } finally {
    await server.close();
  }
}

/** This function makes the reply target of one kind of call. */
function target(id: string, kind: CallKind): ReplyTarget {
  return { id, ...PROTOBUF_TS_GRPCWEB, protocol: "grpc-web", call: kind, reply: (reply, call) => callWith(kind, reply, call) };
}

/** Each reply target of `@protobuf-ts/grpcweb-transport`. */
export const protobufTsGrpcWebReplyTargets: readonly ReplyTarget[] = [target("protobuf-ts/grpc-web-unary", "unary"), target("protobuf-ts/grpc-web-stream", "stream")];

