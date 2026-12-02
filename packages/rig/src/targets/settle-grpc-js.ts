/**
 * The scenarios of C007 for `@grpc/grpc-js`. A server of `node:http2` answers a unary call with messages and then the
 * trailers with `grpc-status` 0. The call has no deadline. The gRPC protocol permits one response message for a unary
 * call. Thus a reply with 2 messages is a protocol error, and the call must end with an error.
 */
import { concatBytes } from "../cuts.ts";
import { envelope, stringValue } from "./connect-web.ts";
import { grpcJsCall } from "./grpc-js.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The limit in ms of each call. */
const LIMIT_MS = 2_000;

/** This function makes a unary call to a server that sends the messages `values`, and gives the outcome of the call. */
async function unaryWith(values: readonly string[]): Promise<EscapeOutcome> {
  const body = concatBytes(values.map((value) => envelope(0, stringValue(value)).bytes));
  const outcome = await grpcJsCall(
    "unary",
    { status: 200, headers: { "content-type": "application/grpc+proto" }, body, trailers: { "grpc-status": "0" } },
    undefined,
    LIMIT_MS,
  );
  if (outcome.kind === "timeout") return { settled: false, outcome: `no outcome in ${String(LIMIT_MS)} ms` };
  return { settled: true, outcome: outcome.kind === "value" ? `resolved ${outcome.values.join(",")}` : `rejected ${outcome.code}: ${outcome.message}` };
}

/** The scenarios of the target `grpc-js/unary-messages`. */
export const scenarios: EscapeScenarios = {
  "unary-one-message": () => unaryWith(["a"]),
  "unary-two-messages": () => unaryWith(["a", "b"]),
};
