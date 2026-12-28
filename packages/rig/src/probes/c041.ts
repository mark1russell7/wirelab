/**
 * The probe of the class C041 on the reply targets: a client treats header names as case-sensitive. The trailer frame
 * of gRPC-web holds its fields as lines of HTTP/1 headers, and HTTP header names are case-insensitive. The document
 * `PROTOCOL-WEB.md` of gRPC tells the server to write lower-case names. A server that does not obey it must not turn
 * an error into a success, and the Connect conformance suite has the same case. Thus a client must read `Grpc-Status` as `grpc-status`, and must give a trailer `X-Trailer` to a caller that asks for `x-trailer`.
 * Each case has a control with the same fields in lower case.
 *
 * The second part of the probe is the merge of request headers. A client has headers of its own, and a call adds or
 * replaces a header. The peer must read the header of the call and each other header of the client.
 */
import { concatBytes } from "../cuts.ts";
import { envelope, grpcWebTrailer, stringValue } from "../targets/connect-web.ts";
import type { Outcome, Verdict } from "../outcome.ts";
import type { ReplyTarget, ValueTarget } from "../targets/target.ts";
import { expectCode, expectTrailer, replyLine, runReplyCases, type ReplyCase, type ReplyResult } from "./replies.ts";
import { refusedOrExact, runValueCases, valueLines, type ValueResult } from "./values.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C041";

/** The ids of the gRPC-web targets of the probe. */
export const TARGET_IDS = ["connect-web/grpc-web-unary", "connect-web/grpc-web-stream", "protobuf-ts/grpc-web-unary", "protobuf-ts/grpc-web-stream"] as const;

/** This function gives a judge that expects the value `value` and no error. */
export function expectValue(value: string): (outcome: Outcome) => Verdict {
  return (outcome) => {
    if (outcome.kind === "timeout") return "inconclusive";
    return outcome.kind === "value" && outcome.values.length === 1 && outcome.values[0] === value ? "pass" : "fail";
  };
}

/** One kind of trailer frame, with its fields in the case of the wire and the judge of the outcome. */
interface Frame {
  /** The value of the dimension `name`. */
  readonly name: string;
  /** The fields of the trailer frame, in the case of the wire. */
  readonly fields: Readonly<Record<string, string>>;
  /** A response message comes before the trailer frame. */
  readonly message: boolean;
  /** The outcome that the judge expects, in words. */
  readonly expected: string;
  readonly judge: (outcome: Outcome) => Verdict;
}

/** The trailer frames of the probe. The probe sends each frame in mixed case and, as a control, in lower case. */
const FRAMES: readonly Frame[] = [
  { name: "Grpc-Status vs grpc-status", fields: { "Grpc-Status": "0" }, message: true, expected: "the value a", judge: expectValue("a") },
  { name: "Grpc-Status vs grpc-status", fields: { "Grpc-Status": "5", "Grpc-Message": "gone" }, message: false, expected: "error NotFound", judge: expectCode("NotFound") },
  { name: "X-Trailer vs x-trailer", fields: { "grpc-status": "0", "X-Trailer": "v" }, message: true, expected: "the trailer x-trailer v", judge: expectTrailer("x-trailer", "v") },
];

/** This function gives the fields of `fields` with lower-case names. */
const lowerCase = (fields: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(fields).map(([name, value]) => [name.toLowerCase(), value]));

/** This function gives each case of the probe: each frame on each target, in mixed case and in lower case. */
export function cases(): ReplyCase[] {
  const out: ReplyCase[] = [];
  for (const target of TARGET_IDS) {
    for (const frame of FRAMES) {
      for (const control of [true, false]) {
        const fields = control ? lowerCase(frame.fields) : frame.fields;
        const body = concatBytes([...(frame.message ? [envelope(0, stringValue("a")).bytes] : []), grpcWebTrailer(fields)]);
        out.push({
          class: CLASS_ID,
          target,
          dims: { headers: "gRPC-web trailer frame", name: frame.name },
          ...(control ? { control: true } : {}),
          detail: `${frame.message ? "one message and " : ""}the trailer frame ${Object.keys(fields).join(", ")}`,
          reply: { status: 200, fields: { "content-type": "application/grpc-web+proto" }, body },
          expected: frame.expected,
          judge: frame.judge,
        });
      }
    }
  }
  return out;
}

/**
 * This function tells if `one` is a known fail. `@protobuf-ts/grpcweb-transport` 2.11.1 reads the names of the trailer
 * frame as case-sensitive (W34). A frame `Grpc-Status: 5` gives DATA_LOSS on a unary call and a success on a server
 * stream. `Grpc-Status: 0` passes by chance, because a missing status after a message is a success. Each case of
 * `@connectrpc/connect-web` 2.3.0 passes.
 */
export function isKnownFail(one: ReplyCase): boolean {
  return one.target.startsWith("protobuf-ts/") && one.detail !== "one message and the trailer frame Grpc-Status";
}

/** This function gives the line of each known fail on the targets in `ids`, in the order of the cases. A control is not a known fail. */
export function knownFailLines(ids: readonly string[]): string[] {
  return cases()
    .filter((one) => ids.includes(one.target) && one.control !== true && isKnownFail(one))
    .map(replyLine);
}

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ReplyTarget[]): Promise<ReplyResult[]> {
  return runReplyCases(cases(), targets);
}

/**
 * This function gives the finding of a header merge case that fails on the releases of the rig, by the target of its
 * line. `rpc()` of `@supabase/postgrest-js` 2.119.2 replaces the header `Prefer` of the client (F0174). `setHeader()`
 * of `graphql-request` 7.4.0 has an effect only on a plain object (F0180). Its merge of the client headers and the
 * request headers compares the names with their case (F0181).
 */
export const MERGE_FINDINGS: Readonly<Record<string, string>> = {
  "postgrest-js/prefer-merge": "F0174",
  "graphql-request/set-header": "F0180",
  "graphql-request/request-header": "F0181",
};

/** This function gives the line of each known fail of the header merge targets `targets`: each case that is not a control. */
export function knownMergeFailLines(targets: readonly ValueTarget[]): string[] {
  return targets.filter((one) => MERGE_FINDINGS[one.id] !== undefined).flatMap((one) => valueLines([one], (value) => value.control !== true));
}

/** This function starts the header merge cases of `targets` and gives each result. A refusal of the headers is a pass. */
export function runMergeProbe(targets: readonly ValueTarget[]): Promise<ValueResult[]> {
  return runValueCases(CLASS_ID, targets, refusedOrExact);
}
