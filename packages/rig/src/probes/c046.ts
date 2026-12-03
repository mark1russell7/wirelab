/**
 * The probe of the class C046 on the reply targets: a timeout or an abort does not cover the whole call. Thus a stalled
 * response hangs the call. Each case sets one control of the caller: the timeout option of the client, or an abort
 * through the abort signal. The case sends a response that stalls before the headers, after the headers, or after the
 * first message of the body.
 *
 * The server keeps the connection open. The call must end with an error near the time of
 * the control. A call that is still pending at the time limit of the rig is a fail.
 *
 * The code of the error is not part of this class: a wrong code is a different class. The expected code is in the
 * text of each case, for a report.
 */
import type { ScriptedReply } from "@mark1russell7/rigor-testkit/http";
import type { Outcome, Verdict } from "../outcome.ts";
import { envelope, grpcWebTrailer, stringValue } from "../targets/connect-web.ts";
import type { CallOptions, ReplyTarget } from "../targets/target.ts";
import { replyLine, runReplyCases, type ReplyCase, type ReplyResult } from "./replies.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C046";

/** The content type of a binary gRPC-web response. */
const GRPC_WEB = "application/grpc-web+proto";

/** The ids of the gRPC-web targets of the probe. Each one takes the call options `timeoutMs` and `abortAfterMs`. */
export const TARGET_IDS = ["connect-web/grpc-web-unary", "connect-web/grpc-web-stream", "protobuf-ts/grpc-web-unary", "protobuf-ts/grpc-web-stream"] as const;

/** The time of the control in ms. It is much shorter than the time limit of the rig (5000 ms). */
const CONTROL_MS = 300;

/** The time in ms before the head of a response that stalls before the headers. It is longer than the time limit of the rig. */
const HOLD_MS = 10_000;

/** The body of a whole response: one message and the trailer frame with the status 0. */
const BODY = [envelope(0, stringValue("a")).bytes, grpcWebTrailer({ "grpc-status": "0" })] as const;

/** One control of the caller: a value of the dimension `control`, its call options and the code that it gives. */
interface Control {
  readonly name: string;
  readonly call: CallOptions;
  readonly code: string;
}

/** The controls of the caller: the timeout option of the client, and an abort through the abort signal. */
const CONTROLS: readonly Control[] = [
  { name: "timeout option", call: { timeoutMs: CONTROL_MS }, code: "DeadlineExceeded" },
  { name: "abort signal", call: { abortAfterMs: CONTROL_MS }, code: "Canceled" },
];

/** One stall of the response: a value of the dimension `stall` and the response. */
interface Stall {
  readonly name: string;
  readonly reply: ScriptedReply;
}

/** The stalls of the response. Each body part is one write, so `stopAfter` stops between the message and the trailer frame. */
const STALLS: readonly Stall[] = [
  { name: "before headers", reply: { status: 200, fields: { "content-type": GRPC_WEB }, body: [...BODY], delayMs: HOLD_MS } },
  { name: "after headers", reply: { status: 200, fields: { "content-type": GRPC_WEB }, body: [...BODY], stopAfter: 0 } },
  { name: "mid-body", reply: { status: 200, fields: { "content-type": GRPC_WEB }, body: [...BODY], stopAfter: 1 } },
];

/** The response of the control cases: the whole response, with no stall. */
const WHOLE: ScriptedReply = { status: 200, fields: { "content-type": GRPC_WEB }, body: [...BODY] };

/**
 * This function gives the judge of a stalled call: an error passes, because the control ended the call. A value
 * fails, because no whole response came. A call that is still pending at the time limit of the rig fails: that is the
 * fault of this class.
 */
export function expectEnd(): (outcome: Outcome) => Verdict {
  return (outcome) => (outcome.kind === "error" ? "pass" : "fail");
}

/** This function gives the judge of a control case: the value "a" of the whole response passes. */
export function expectValue(): (outcome: Outcome) => Verdict {
  return (outcome) => {
    if (outcome.kind === "timeout") return "inconclusive";
    return outcome.kind === "value" && outcome.values.length === 1 && outcome.values[0] === "a" ? "pass" : "fail";
  };
}

/** This function gives each case of the probe: each control with each stall on each target, and a control case for each control. */
export function cases(): ReplyCase[] {
  const out: ReplyCase[] = [];
  for (const target of TARGET_IDS) {
    for (const control of CONTROLS) {
      out.push({
        class: CLASS_ID,
        target,
        dims: {},
        detail: `${control.name} ${CONTROL_MS} ms, no stall`,
        control: true,
        reply: WHOLE,
        call: control.call,
        expected: `the value "a"`,
        judge: expectValue(),
      });
      for (const stall of STALLS) {
        out.push({
          class: CLASS_ID,
          target,
          dims: { control: control.name, stall: stall.name, transport: "fetch" },
          detail: `${control.name} ${CONTROL_MS} ms, stall ${stall.name}`,
          reply: stall.reply,
          call: control.call,
          expected: `an error (${control.code}) near ${CONTROL_MS} ms, not a pending call`,
          judge: expectEnd(),
        });
      }
    }
  }
  return out;
}

/**
 * This function tells if `one` is a known fail. The timeout option of `@protobuf-ts/grpcweb-transport` 2.11.1 only
 * sends `grpc-timeout` (F0243, W34). A stalled response hangs the call until the time limit of the rig. The abort
 * signal ends each stalled call. Each case of `@connectrpc/connect-web` 2.3.0 passes.
 */
export function isKnownFail(one: ReplyCase): boolean {
  return one.target.startsWith("protobuf-ts/") && one.dims["control"] === "timeout option";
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
