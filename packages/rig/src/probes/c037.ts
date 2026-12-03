/**
 * The probe of the class C037 on the reply targets: an escape sequence decodes to the wrong text. The status message
 * of gRPC and gRPC-web is percent-encoded on the wire. Each `%`, and each byte of its UTF-8 form outside printable
 * ASCII, becomes `%XX`. A client decodes it, so the caller gets the text of the server. Each case sends a
 * status code and a message with a valid escape. The caller must get the code of the wire and the decoded text.
 *
 * A bad escape is a different class (C003): the probe of C003 sends it, and the code of the wire must stay.
 */
import type { ScriptedReply } from "@mark1russell7/rigor-testkit/http";
import { concatBytes } from "../cuts.ts";
import type { Outcome, Verdict } from "../outcome.ts";
import { envelope, grpcWebTrailer, stringValue } from "../targets/connect-web.ts";
import type { ReplyTarget } from "../targets/target.ts";
import { replyLine, runReplyCases, type ReplyCase, type ReplyResult } from "./replies.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C037";

/** The content type of a binary gRPC-web response. */
const GRPC_WEB = "application/grpc-web+proto";

/** The ids of the gRPC-web targets of the probe. */
export const TARGET_IDS = ["connect-web/grpc-web-unary", "connect-web/grpc-web-stream", "protobuf-ts/grpc-web-unary", "protobuf-ts/grpc-web-stream"] as const;

/** One place of a status message in a gRPC-web response. */
interface Place {
  /** The place, in words. */
  readonly name: string;
  /** The code that the caller must get. */
  readonly code: string;
  /** This function gives the response with the status message `message`, as it is on the wire. */
  readonly reply: (message: string) => ScriptedReply;
}

/** The places of a status message: the trailer frame after a message, and the headers of a trailers-only response. */
const PLACES: readonly Place[] = [
  {
    name: "trailer frame, grpc-status 5",
    code: "NotFound",
    reply: (message) => ({
      status: 200,
      fields: { "content-type": GRPC_WEB },
      body: concatBytes([envelope(0, stringValue("a")).bytes, grpcWebTrailer({ "grpc-status": "5", "grpc-message": message })]),
    }),
  },
  {
    name: "trailers-only headers, grpc-status 14",
    code: "Unavailable",
    reply: (message) => ({ status: 200, fields: { "content-type": GRPC_WEB, "grpc-status": "14", "grpc-message": message } }),
  },
];

/** One status message: its form on the wire, the text that the caller must get, and the escape, a value of the catalog. */
interface Message {
  readonly wire: string;
  readonly text: string;
  readonly escape: string;
}

/** The status messages with a valid escape: a space, a two-byte UTF-8 character and the escape of `%` itself. */
const MESSAGES: readonly Message[] = [
  { wire: "not%20found", text: "not found", escape: "%20" },
  { wire: "caf%C3%A9", text: "café", escape: "%C3%A9" },
  { wire: "100%25", text: "100%", escape: "%25" },
];

/** The status message of the control cases: printable ASCII with no escape. */
const CONTROL_MESSAGE = "gone";

/**
 * This function gives a judge that expects an error with the code `code` and a message that holds `text`. The message
 * must not hold `wire`, the form of the text on the wire. A message can have a prefix, for example the code of a
 * `ConnectError`. A timeout is inconclusive.
 */
export function expectMessage(code: string, text: string, wire: string): (outcome: Outcome) => Verdict {
  return (outcome) => {
    if (outcome.kind === "timeout") return "inconclusive";
    if (outcome.kind !== "error" || outcome.code !== code) return "fail";
    return outcome.message.includes(text) && (wire === text || !outcome.message.includes(wire)) ? "pass" : "fail";
  };
}

/** This function gives each case of the probe: each place with each message on each target, and a control for each place. */
export function cases(): ReplyCase[] {
  const out: ReplyCase[] = [];
  for (const target of TARGET_IDS) {
    for (const place of PLACES) {
      out.push({
        class: CLASS_ID,
        target,
        dims: {},
        detail: `${place.name}, grpc-message "${CONTROL_MESSAGE}"`,
        control: true,
        reply: place.reply(CONTROL_MESSAGE),
        expected: `error ${place.code} with the message "${CONTROL_MESSAGE}"`,
        judge: expectMessage(place.code, CONTROL_MESSAGE, CONTROL_MESSAGE),
      });
      for (const message of MESSAGES) {
        out.push({
          class: CLASS_ID,
          target,
          dims: { escape: message.escape, place: "status message" },
          detail: `${place.name}, grpc-message "${message.wire}"`,
          reply: place.reply(message.wire),
          expected: `error ${place.code} with the message "${message.text}"`,
          judge: expectMessage(place.code, message.text, message.wire),
        });
      }
    }
  }
  return out;
}

/**
 * This function tells if `one` is a known fail. `@protobuf-ts/grpcweb-transport` 2.11.1 does not decode the percent
 * encoding of `grpc-message` (F0242, W34). The caller gets the text of the wire. Each case of `@connectrpc/connect-web`
 * 2.3.0 passes.
 */
export function isKnownFail(one: ReplyCase): boolean {
  return one.target.startsWith("protobuf-ts/");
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
