/**
 * The probe of the class C041 on the reply targets: a client treats header names as case-sensitive. The trailer frame
 * of gRPC-web holds its fields as lines of HTTP/1 headers, and HTTP header names are case-insensitive. Thus a client
 * must read `Grpc-Status` as `grpc-status`, and must give a trailer `X-Trailer` to a caller that asks for `x-trailer`.
 * Each case has a control with the same fields in lower case.
 */
import { concatBytes } from "../cuts.ts";
import { envelope, grpcWebTrailer, stringValue } from "../targets/connect-web.ts";
import type { Outcome, Verdict } from "../outcome.ts";
import type { ReplyTarget } from "../targets/target.ts";
import { expectCode, expectTrailer, replyLine, runReplyCases, type ReplyCase, type ReplyResult } from "./replies.ts";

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
