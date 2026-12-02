/**
 * The probe of the class C034 on the reply targets: the error code of a wire status is mapped wrong. A Connect unary
 * error has a JSON body. When the body is not an error object, the code comes from the HTTP status. A gRPC-web response
 * with no `grpc-status` gets the code of its HTTP status from the table of gRPC. A stream with no end marker is a
 * protocol error. The universal transports of `@connectrpc/connect` give the code of each case.
 *
 * The cases of `pusher-js` send a first frame of the handshake, and the close code of the frame gives the action of
 * the client.
 */
import { concatBytes } from "../cuts.ts";
import { envelope, grpcWebTrailer, stringValue } from "../targets/connect-web.ts";
import { GRAPHQL_ERRORS, graphqlQueryTargetIds } from "../targets/graphql-over-http.ts";
import type { Outcome, Verdict } from "../outcome.ts";
import type { ReplyTarget } from "../targets/target.ts";
import { expectCode, expectOneOf, replyLine, runReplyCases, type ReplyCase, type ReplyResult } from "./replies.ts";

/** The id of the class of this probe. */
export const CLASS_ID = "C034";

/**
 * The HTTP statuses of the unary cases, with the dimension value and the code of the HTTP status. The codes come from
 * the table "HTTP to Error Code" of the Connect protocol.
 */
const STATUSES: readonly (readonly [number, string, string])[] = [
  [400, "HTTP 400", "Internal"],
  [422, "HTTP 422", "Unknown"],
  [503, "HTTP 503", "Unavailable"],
];

/** One error body of a unary case. */
interface Body {
  /** The value of the dimension `body`. */
  readonly name: string;
  /** The content type of the response. */
  readonly contentType: string;
  /** The text of the body. */
  readonly text: string;
  /** The code of the error in the body. It is undefined when the code comes from the HTTP status. */
  readonly code?: string;
  /** A valid error body of the Connect protocol is a control. */
  readonly control?: boolean;
}

/** The error bodies of the unary cases. */
const BODIES: readonly Body[] = [
  { name: "spec JSON", contentType: "application/json", text: JSON.stringify({ code: "not_found", message: "gone" }), code: "NotFound", control: true },
  { name: "not JSON", contentType: "application/json", text: "Too Many Requests" },
  { name: "HTML page", contentType: "text/html", text: "<html><body>Bad Gateway</body></html>" },
  { name: "empty", contentType: "application/json", text: "" },
];

/** The stream targets, with their content type and the code of the universal transport for a stream with no end marker. */
const STREAMS: readonly (readonly [string, string, string])[] = [
  ["connect-web/connect-stream", "application/connect+proto", "InvalidArgument"],
  ["connect-web/grpc-web-stream", "application/grpc-web+proto", "Internal"],
  ["protobuf-ts/grpc-web-stream", "application/grpc-web+proto", "Internal"],
];

/** The gRPC-web unary targets of the table of HTTP statuses. */
const GRPC_WEB_UNARY = ["connect-web/grpc-web-unary", "protobuf-ts/grpc-web-unary"] as const;

/**
 * The gRPC unary targets over HTTP/2. Each case has the form of gRPC-web. The target changes it into a gRPC
 * response: the trailer frame of the body becomes the HTTP/2 trailers.
 */
const GRPC_UNARY = ["grpc-js/unary"] as const;

/**
 * The HTTP statuses of a gRPC-web response with no `grpc-status`, with the code of each status. The codes come from the
 * table of `doc/http-grpc-status-mapping.md` of gRPC. Another status, for example 409, 412 or 422, gives `Unknown`.
 */
const GRPC_STATUSES: readonly (readonly [number, string])[] = [
  [400, "Internal"],
  [401, "Unauthenticated"],
  [403, "PermissionDenied"],
  [404, "Unimplemented"],
  [409, "Unknown"],
  [412, "Unknown"],
  [422, "Unknown"],
  [429, "Unavailable"],
  [502, "Unavailable"],
  [503, "Unavailable"],
  [504, "Unavailable"],
];

/**
 * This function gives the gRPC-web cases of the table of HTTP statuses. Each status has a case with an empty body and a
 * case with an HTML page. The control has the status 5 in the trailers of an HTTP 200.
 */
function grpcWebStatusCases(): ReplyCase[] {
  const out: ReplyCase[] = [];
  for (const target of [...GRPC_WEB_UNARY, ...GRPC_UNARY]) {
    out.push({
      class: CLASS_ID,
      target,
      dims: { body: "gRPC-web trailers" },
      control: true,
      detail: "HTTP 200 with grpc-status 5 in the trailer frame",
      reply: { status: 200, fields: { "content-type": "application/grpc-web+proto" }, body: grpcWebTrailer({ "grpc-status": "5", "grpc-message": "gone" }) },
      expected: "error NotFound",
      judge: expectCode("NotFound"),
    });
    for (const [status, code] of GRPC_STATUSES) {
      for (const [body, contentType, text] of [
        ["empty", "application/grpc-web+proto", ""],
        ["HTML page", "text/html", "<html><body>Bad Gateway</body></html>"],
      ] as const) {
        out.push({
          class: CLASS_ID,
          target,
          dims: { body, status: `HTTP ${String(status)}` },
          detail: `gRPC-web HTTP ${String(status)} with no grpc-status, ${contentType}, body ${body}`,
          reply: { status, fields: { "content-type": contentType }, body: text },
          expected: `error ${code}`,
          judge: expectCode(code),
        });
      }
    }
  }
  return out;
}

/** The content type of a binary gRPC-web response. */
const GRPC_WEB = "application/grpc-web+proto";

/** One gRPC-web response that breaks the protocol, with the code that the client gives. */
interface ProtocolFault {
  /** The value of the dimension `body`. */
  readonly body: string;
  /** The value of the dimension `status`. */
  readonly status: string;
  /** The text of the case, for a report. */
  readonly detail: string;
  /** The header fields of the response, after the content type. */
  readonly fields?: Readonly<Record<string, string>>;
  /** The content type of the response. */
  readonly contentType?: string;
  /** The bytes of the body. */
  readonly bytes: Uint8Array;
  /** The code of the error, or the codes that each pass. */
  readonly code: string | readonly string[];
  /** The fault applies to a server stream too. */
  readonly stream?: boolean;
  /** The fault does not apply to the gRPC targets over HTTP/2. */
  readonly noGrpc?: boolean;
}

/** A message with the value "a". */
const MESSAGE_A = envelope(0, stringValue("a")).bytes;

/**
 * The gRPC-web responses that break the protocol. The codes come from the table "Status codes generated by the library"
 * of `doc/statuscodes.md` of gRPC, and from the cases `grpc-web-client/unexpected` of the Connect conformance suite.
 * A wrong number of messages for a unary call is `Unimplemented`. A status that the client cannot read is `Unknown`.
 * A message that the client cannot decode is `Internal`.
 *
 * A trailer with no status is `Unknown` in that table, and `Internal` in connect-web. Each of the two is an error,
 * and the fault is a success.
 */
const PROTOCOL_FAULTS: readonly ProtocolFault[] = [
  {
    body: "gRPC-web trailers",
    status: "trailer with no status",
    detail: "a trailer frame with grpc-message and no grpc-status",
    bytes: grpcWebTrailer({ "grpc-message": "error" }),
    code: ["Unknown", "Internal"],
    stream: true,
  },
  {
    body: "gRPC-web trailers",
    status: "message and trailer with no status",
    detail: "a message, then a trailer frame with grpc-message and no grpc-status",
    bytes: concatBytes([MESSAGE_A, grpcWebTrailer({ "grpc-message": "error" })]),
    code: ["Unknown", "Internal"],
    stream: true,
  },
  {
    body: "gRPC-web trailers",
    status: "OK with no message",
    detail: "a trailer frame with grpc-status 0 and no message",
    bytes: grpcWebTrailer({ "grpc-status": "0" }),
    code: "Unimplemented",
  },
  {
    body: "trailers-only headers",
    status: "OK with no message",
    detail: "grpc-status 0 in the headers and an empty body",
    fields: { "grpc-status": "0" },
    bytes: new Uint8Array(0),
    code: "Unimplemented",
  },
  {
    body: "gRPC-web trailers",
    status: "two unary messages",
    detail: "2 messages, then a trailer frame with grpc-status 0",
    bytes: concatBytes([MESSAGE_A, envelope(0, stringValue("b")).bytes, grpcWebTrailer({ "grpc-status": "0" })]),
    code: "Unimplemented",
    // @grpc/grpc-js 1.14.7 does not end this call, so the case gives no verdict here. It is a fault of C007 (W36-R1).
    noGrpc: true,
  },
  {
    body: "gRPC-web trailers",
    status: "header status beside a body trailer",
    detail: "grpc-status 8 in the headers, then a trailer frame with grpc-status 9",
    fields: { "grpc-status": "8" },
    bytes: grpcWebTrailer({ "grpc-status": "9" }),
    code: "FailedPrecondition",
  },
  {
    body: "empty",
    status: "another content type",
    detail: "HTTP 200 with the content type image/jpeg and an empty body",
    contentType: "image/jpeg",
    bytes: new Uint8Array(0),
    code: "Unknown",
  },
  {
    body: "gRPC-web trailers",
    status: "another codec",
    detail: "the content type application/grpc-web+json, a JSON message and a trailer frame with grpc-status 0",
    contentType: "application/grpc-web+json",
    bytes: concatBytes([envelope(0, JSON.stringify({ value: "a" })).bytes, grpcWebTrailer({ "grpc-status": "0" })]),
    code: "Internal",
  },
  {
    body: "gRPC-web trailers",
    status: "unknown compression",
    detail: "grpc-encoding foo, a message with the compressed flag and a trailer frame with grpc-status 0",
    fields: { "grpc-encoding": "foo" },
    bytes: concatBytes([envelope(1, stringValue("a")).bytes, grpcWebTrailer({ "grpc-status": "0" })]),
    code: "Internal",
  },
  {
    body: "gRPC-web trailers",
    status: "compressed flag with identity",
    detail: "grpc-encoding identity, a message with the compressed flag and a trailer frame with grpc-status 0",
    fields: { "grpc-encoding": "identity" },
    bytes: concatBytes([envelope(1, stringValue("a")).bytes, grpcWebTrailer({ "grpc-status": "0" })]),
    code: "Internal",
  },
];

/** The gRPC-web stream targets of the protocol faults. */
const GRPC_WEB_STREAM = ["connect-web/grpc-web-stream", "protobuf-ts/grpc-web-stream"] as const;

/** The gRPC stream targets over HTTP/2 of the protocol faults. */
const GRPC_STREAM = ["grpc-js/stream"] as const;

/**
 * This function gives the gRPC-web cases of the protocol faults. Each fault goes to each unary target. A fault with
 * the field `stream` also goes to each stream target. A fault with the field `noGrpc` does not go to the gRPC targets.
 */
function grpcWebProtocolCases(): ReplyCase[] {
  const out: ReplyCase[] = [];
  for (const fault of PROTOCOL_FAULTS) {
    const unary: readonly string[] = fault.noGrpc === true ? GRPC_WEB_UNARY : [...GRPC_WEB_UNARY, ...GRPC_UNARY];
    const stream: readonly string[] = fault.noGrpc === true ? GRPC_WEB_STREAM : [...GRPC_WEB_STREAM, ...GRPC_STREAM];
    const targets: readonly string[] = fault.stream === true ? [...unary, ...stream] : unary;
    for (const target of targets) {
      out.push({
        class: CLASS_ID,
        target,
        dims: { body: fault.body, status: fault.status },
        detail: `gRPC-web: ${fault.detail}`,
        reply: { status: 200, fields: { "content-type": fault.contentType ?? GRPC_WEB, ...fault.fields }, body: fault.bytes },
        expected: `error ${typeof fault.code === "string" ? fault.code : fault.code.join(" or ")}`,
        judge: typeof fault.code === "string" ? expectCode(fault.code) : expectOneOf(fault.code),
      });
    }
  }
  return out;
}

/** The media type of a GraphQL response, with its charset. */
const GRAPHQL_RESPONSE = "application/graphql-response+json; charset=utf-8";

/** A GraphQL result with one request error and no data. */
const REQUEST_ERROR = JSON.stringify({ errors: [{ message: "real failure" }] });

/**
 * This function gives the GraphQL cases. A reply 400 or 422 of `application/graphql-response+json` holds the GraphQL
 * errors, so the caller must get them. A batch reply with an error in one item must give that error too.
 */
function graphqlCases(): ReplyCase[] {
  const shared = { class: CLASS_ID, expected: "the GraphQL errors", judge: expectCode(GRAPHQL_ERRORS) };
  const out: ReplyCase[] = [];
  for (const target of graphqlQueryTargetIds) {
    for (const status of [400, 422]) {
      out.push({
        ...shared,
        target,
        dims: { body: "spec JSON", status: `HTTP ${String(status)}` },
        detail: `HTTP ${String(status)} of application/graphql-response+json with one GraphQL error`,
        reply: { status, fields: { "content-type": GRAPHQL_RESPONSE }, body: REQUEST_ERROR },
      });
    }
    out.push({
      ...shared,
      target,
      dims: {},
      detail: "HTTP 200 with one GraphQL error",
      control: true,
      reply: { status: 200, fields: { "content-type": GRAPHQL_RESPONSE }, body: REQUEST_ERROR },
    });
  }
  out.push({
    ...shared,
    target: "graphql-request/batch",
    dims: { body: "spec JSON", status: "batch with errors" },
    detail: "HTTP 200 with a batch of 2 results, and one GraphQL error in the second",
    reply: { status: 200, fields: { "content-type": "application/json" }, body: JSON.stringify([{ data: { a: 1 } }, { data: null, errors: [{ message: "real failure" }] }]) },
  });
  return out;
}

/**
 * This function gives a judge of a session of `pusher-js`. The judge passes a session that ends in `state` with no
 * error out of a socket event. When `again` is true, the client must connect again after the first frame.
 */
export function expectSession(state: string, again: boolean): (outcome: Outcome) => Verdict {
  return (outcome) => {
    if (outcome.kind === "timeout") return "inconclusive";
    if (outcome.kind !== "value" || outcome.values.some((value) => value.startsWith("uncaught="))) return "fail";
    const connections = Number(outcome.values.find((value) => value.startsWith("connections="))?.slice("connections=".length));
    return outcome.values.includes(`state=${state}`) && connections > 1 === again ? "pass" : "fail";
  };
}

/** This function gives a frame `pusher:error` with `code`. */
const pusherError = (code: number | null): string => JSON.stringify({ event: "pusher:error", data: { code, message: "Something went wrong" } });

/**
 * The first frames of the handshake cases of `pusher-js`. A code of 4000 to 4099 refuses the connection, and the
 * client does not connect again. A code of 4100 to 4199 backs off, 4200 to 4299 retries, and 1002 to 1004 back off.
 * Another code below 4000, and a null code, back off, as for a close of the socket. An invalid handshake is not a
 * refusal, so the client connects again.
 */
const PUSHER_FRAMES: readonly (readonly [string, string | undefined, string, boolean])[] = [
  ["the code 4001", undefined, pusherError(4001), false],
  ["the code 4100", undefined, pusherError(4100), true],
  ["the code 4200", undefined, pusherError(4200), true],
  ["the code 1002", undefined, pusherError(1002), true],
  ["the unknown code 4300", undefined, pusherError(4300), false],
  ["a null code", "null code", pusherError(null), true],
  ["the code 1006", "code below 4000", pusherError(1006), true],
  ["the code 99", "unknown code 99", pusherError(99), true],
  ["no activity timeout", "invalid handshake", JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.1" }) }), true],
  ["a frame that is not JSON", "invalid handshake", "Bad Gateway", true],
  ["an event that is not of the handshake", "invalid handshake", JSON.stringify({ event: "pusher:ping", data: {} }), true],
];

/** This function gives the handshake cases of `pusher-js`, and a control with a valid handshake. */
function pusherCases(): ReplyCase[] {
  const out: ReplyCase[] = PUSHER_FRAMES.map(([name, status, frame, again]) => ({
    class: CLASS_ID,
    target: "pusher-js/handshake",
    dims: status === undefined ? {} : { status },
    ...(status === undefined ? { control: true } : {}),
    detail: `a first frame pusher:error or handshake with ${name}`,
    reply: { status: 101, body: frame },
    expected: again ? "the client connects again" : "the client stays disconnected",
    judge: again ? expectSession("connected", true) : expectSession("disconnected", false),
  }));
  out.push({
    class: CLASS_ID,
    target: "pusher-js/handshake",
    dims: {},
    control: true,
    detail: "a valid handshake as the first frame",
    reply: { status: 101, body: JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.1", activity_timeout: 120 }) }) },
    expected: "the client connects",
    judge: expectSession("connected", false),
  });
  return out;
}

/**
 * This function gives each case of the probe: each body with each status and each stream with no end marker. It also
 * gives the table of HTTP statuses of gRPC-web.
 */
export function cases(): ReplyCase[] {
  const out: ReplyCase[] = [];
  for (const body of BODIES) {
    for (const [status, statusName, statusCode] of STATUSES) {
      const code = body.code ?? statusCode;
      out.push({
        class: CLASS_ID,
        target: "connect-web/connect-unary",
        dims: { body: body.name, status: statusName },
        ...(body.control === true ? { control: true } : {}),
        detail: `unary HTTP ${status}, ${body.contentType}, body ${JSON.stringify(body.text.slice(0, 30))}`,
        reply: { status, fields: { "content-type": body.contentType }, body: body.text },
        expected: `error ${code}`,
        judge: expectCode(code),
      });
    }
  }
  for (const [target, contentType, code] of STREAMS) {
    out.push({
      class: CLASS_ID,
      target,
      dims: { status: "stream with no end marker" },
      detail: "2 data frames and no end marker",
      reply: {
        status: 200,
        fields: { "content-type": contentType },
        body: concatBytes([envelope(0, stringValue("a")).bytes, envelope(0, stringValue("b")).bytes]),
      },
      expected: `error ${code}`,
      judge: expectCode(code),
    });
  }
  return [...out, ...grpcWebStatusCases(), ...grpcWebProtocolCases(), ...graphqlCases(), ...pusherCases()];
}

/**
 * This function tells if `one` is a case that fails on the releases of the rig.
 *
 * On connect-web, a body that is not JSON loses the code of the HTTP status. The status 422 gives `Unknown`, as the
 * parse error does. Thus that case passes by chance. A stream with no end marker gives `Unknown`. These fails are the
 * candidates c2 and c3 of the W16 review of connect-web.
 *
 * The client of graphql-http does not read the GraphQL errors of a 4xx (F0209). A batch of graphql-request loses the
 * errors of its items (F0178). After an invalid handshake, pusher-js 8.6.0 does not connect again (F0070). It also does
 * not connect again after a code with no action (F0072).
 *
 * protobuf-ts gives a success for a trailer with no status, and wrong codes for the other gRPC-web protocol faults,
 * except a JSON codec.
 *
 * grpc-js gives an error with no code for a message with the compressed flag and no supported encoding (F0247). It
 * gives `Internal` for a response with another content type and no trailers (F0248).
 */
export function isKnownFail(one: ReplyCase): boolean {
  return (
    one.dims["status"] === "stream with no end marker" ||
    one.target === "graphql-http/query" ||
    one.target === "graphql-request/batch" ||
    one.target === "pusher-js/handshake" ||
    (one.target === "connect-web/connect-unary" &&
      ["not JSON", "empty"].includes(one.dims["body"] ?? "") &&
      ["HTTP 400", "HTTP 503"].includes(one.dims["status"] ?? "")) ||
    // protobuf-ts 2.11.1 maps an HTTP status with the table of google.rpc, not with the table of gRPC (F0241, W34).
    (one.target === "protobuf-ts/grpc-web-unary" && ["HTTP 400", "HTTP 404", "HTTP 409", "HTTP 412", "HTTP 429", "HTTP 502", "HTTP 504"].includes(one.dims["status"] ?? "")) ||
    // protobuf-ts 2.11.1 reads a trailer with no grpc-status as OK (F0244). It gives DataLoss or the header status for
    // the other protocol faults (F0245, W34).
    (one.target.startsWith("protobuf-ts/") && PROTOCOL_FAULTS.some((fault) => fault.status === one.dims["status"] && fault.status !== "another codec")) ||
    (one.target === "grpc-js/unary" && ["unknown compression", "compressed flag with identity", "another content type"].includes(one.dims["status"] ?? ""))
  );
}

/**
 * This function gives the line of each known fail of C034 on the targets with an id in `ids`, in the order of the
 * cases. A control is not a known fail.
 */
export function knownFailLines(ids: readonly string[]): string[] {
  return cases()
    .filter((one) => ids.includes(one.target) && one.control !== true && isKnownFail(one))
    .map(replyLine);
}

/** This function starts the probe on `targets` and gives each result. */
export function runProbe(targets: readonly ReplyTarget[]): Promise<ReplyResult[]> {
  return runReplyCases(cases(), targets);
}
