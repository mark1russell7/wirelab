/**
 * The sweeps of the HTTP clients of the rig: one case of a class for each client of `http-callers.ts`. The classes are
 * C003 (the cause of an error), C007 (a call that does not settle), C009 (a rejected value that is not an `Error`), C033
 * (an error body that becomes a success), C041 (the names of the headers), C043 (a falsy value), C046 (a stalled
 * reply), C048 (the URL of the request) and C049 (the credentials).
 */
import { concatBytes } from "../cuts.ts";
import { envelope, grpcWebTrailer } from "./connect-web.ts";
import { fieldValues, httpCallers, startRecorder, type CallInput, type CallPart, type HttpCaller, type PeerMode, type PeerReply, type RecordedRequest } from "./http-callers.ts";
import { falsyName, sweepTarget, jsonText, type SweepCase } from "./sweep-cases.ts";
import type { ValueTarget } from "./target.ts";
import { tick } from "./until.ts";

/** The path of the base URL of each call. */
const PATH = "/base/x";

/** This function gives the callers that take each part of `parts`, with no caller of `without`. */
const callersOf = (parts: readonly CallPart[], without: readonly string[] = []): readonly HttpCaller[] =>
  httpCallers.filter((caller) => parts.every((part) => caller.takes.includes(part)) && !without.includes(caller.package));

/** This function makes one call of `caller` on a peer that accepts it, and gives the requests of the peer. */
export async function requestsOf(caller: HttpCaller, input: Omit<CallInput, "base"> = {}, base: string = PATH): Promise<readonly RecordedRequest[]> {
  const peer = await startRecorder(caller.reply);
  try {
    await caller.call({ ...input, base: `${peer.origin}${base}` });
    return peer.requests;
  } finally {
    await peer.close();
  }
}

/** This function gives the value that `call` rejects with, or undefined when the call resolves. */
export async function rejection(call: () => Promise<unknown>): Promise<{ readonly error: unknown } | undefined> {
  try {
    await call();
    return undefined;
  } catch (error) {
    return { error };
  }
}

/** The depth to which `causeText` reads the causes of an error. */
const MAX_DEPTH = 8;

/** The fields of an error that hold its cause. `errors` is the field of an `AggregateError`. */
const CAUSE_FIELDS = ["cause", "description", "networkError", "originalError", "originalRequest", "error", "info", "errors"] as const;

/** This function gives the text of `error` and of each error in it. A client keeps the cause in one of `CAUSE_FIELDS`. */
export function causeText(error: unknown, depth = 0): string {
  if (depth > MAX_DEPTH || error === undefined || error === null) return String(error);
  if (Array.isArray(error)) return error.map((one) => causeText(one, depth + 1)).join(" ");
  if (typeof error !== "object") return String(error);
  const fields = error as Readonly<Record<string, unknown>>;
  const own = [fields["name"], fields["message"], fields["code"], fields["details"], fields["reason"]].filter((one) => typeof one === "string");
  return [...own, ...CAUSE_FIELDS.filter((name) => fields[name] !== undefined && fields[name] !== error).map((name) => causeText(fields[name], depth + 1))].join(" ");
}

/** This function gives the values of a call that settles: `rejects an Error`, `rejects` with another type, or `resolves`. */
async function settleText(call: () => Promise<unknown>): Promise<string> {
  const failed = await rejection(call);
  if (failed === undefined) return "resolves";
  return failed.error instanceof Error ? "rejects an Error" : `rejects ${failed.error === null ? "null" : `a ${typeof failed.error}`}`;
}

/** The control of the sweeps with a failure: the client accepts the reply of the peer. */
const acceptedControl = (caller: HttpCaller): SweepCase => ({
  detail: "control: a call with the reply of the client",
  control: true,
  expected: ["resolves"],
  call: async () => [await settleText(() => requestsOf(caller))],
});

/** The query string that a client with a base path only does not take. */
const takesQuery = (caller: HttpCaller): boolean => caller.path(PATH) === PATH;

/** A base path with an escape. */
const ESCAPED = "/base/x%20y";

/** The clients whose documentation has no rule for a slash at the end of the base URL. `@supabase/postgrest-js` joins the base URL and `/`. */
const NO_SLASH_RULE = ["@supabase/postgrest-js"];

/** The targets of C048: the request has the path and the query of the URL of the app. */
export const httpUrlTargets: readonly ValueTarget[] = httpCallers.map((caller) => {
  const parts = async (query: string, base: string = PATH): Promise<readonly string[]> => {
    const { pathname, searchParams } = new URL((await requestsOf(caller, {}, `${base}${query}`))[0]?.url ?? "", "http://peer.invalid");
    return [`path ${pathname}`, ...(query === "" ? [] : [`a ${jsonText(searchParams.get("a"))}`])];
  };
  const path = `path ${new URL(caller.path(PATH), "http://peer.invalid").pathname}`;
  if (!takesQuery(caller)) {
    return sweepTarget(caller.package, "request-url", [
      { detail: "a base URL with a path", control: true, expected: [path], call: () => parts("") },
      { detail: "a base path with an escape", expected: [`path ${new URL(caller.path(ESCAPED), "http://peer.invalid").pathname}`], call: () => parts("", ESCAPED) },
      ...(NO_SLASH_RULE.includes(caller.package) ? [] : [{ detail: "a base path with a slash at the end", expected: [path], call: () => parts("", `${PATH}/`) }]),
    ]);
  }
  return sweepTarget(caller.package, "request-url", [
    { detail: "a URL with a path", control: true, expected: [path], call: () => parts("") },
    { dims: { derived: "query" }, detail: "a query with an escape", expected: [path, `a ${jsonText("1 2")}`], call: () => parts("?a=1%202") },
    { dims: { derived: "query", url: "second ? in query" }, detail: "a query with a second ?", expected: [path, `a ${jsonText("1?b=2")}`], call: () => parts("?a=1?b=2") },
  ]);
});

/** The media type that the app sets in place of the media type of the client. */
const MEDIA_TYPE = "application/rig";

/** The clients whose documentation gives the field `Content-Type` to the protocol, so an app cannot set it. */
const FIXED_MEDIA_TYPE = ["@connectrpc/connect-node", "@connectrpc/connect-web", "@protobuf-ts/grpcweb-transport"];

/** The targets of C041: the case of a header name of the app does not change the fields on the wire. */
export const headerCaseTargets: readonly ValueTarget[] = callersOf(["headers"]).map((caller) => {
  const field = (name: string, value: string) => async (): Promise<readonly string[]> => fieldValues((await requestsOf(caller, { headers: { [name]: value } }))[0], name);
  return sweepTarget(caller.package, "header-names", [
    { dims: { headers: "plain object" }, detail: "x-rig in lower case", control: true, expected: ["1"], call: field("x-rig", "1") },
    { dims: { headers: "plain object" }, detail: "X-Rig in title case", expected: ["1"], call: field("X-Rig", "1") },
    ...(FIXED_MEDIA_TYPE.includes(caller.package)
      ? []
      : [
          {
            dims: { headers: "plain object" },
            detail: "Content-Type gives the fields of content-type",
            expected: ["one field", "the same value"],
            call: async (): Promise<readonly string[]> => {
              const [lower, title] = [await field("content-type", MEDIA_TYPE)(), await field("Content-Type", MEDIA_TYPE)()];
              // One field with a list of two media types is the join of two fields.
              const one = title.length === 1 && title[0]?.includes(",") === false;
              return [one ? "one field" : `fields ${title.join(" + ")}`, jsonText(lower) === jsonText(title) ? "the same value" : `${lower.join(" + ")} in lower case`];
            },
          },
        ]),
  ]);
});

/** The access token of the app. */
const TOKEN = "Bearer rig-token";

/** The targets of C049: the peer sees the access token on the request of the client. */
export const authorizationTargets: readonly ValueTarget[] = callersOf(["headers"], ["aws4fetch"]).map((caller) => {
  const tokens = async (headers: Readonly<Record<string, string>>): Promise<readonly string[]> =>
    (await requestsOf(caller, { headers })).map((request) => `authorization ${fieldValues(request, "authorization").join(" + ") || "none"}`);
  return sweepTarget(caller.package, "authorization", [
    { detail: "control: no access token", control: true, expected: ["authorization none"], call: () => tokens({}) },
    { dims: { credential: "access token", path: "first join" }, detail: "an access token on the first request", expected: [`authorization ${TOKEN}`], call: () => tokens({ authorization: TOKEN }) },
  ]);
});

/** The time in ms before the app aborts a call. */
const ABORT_MS = 100;

/** The time in ms after the abort or the cut in which a call settles. It is longer than the time-outs of `http-callers.ts`. */
const SETTLE_MS = 3_000;

/** This function gives how a call on a peer in the mode `mode` settles. When `abort` is true, the app aborts the call. */
async function stalled(caller: HttpCaller, mode: PeerMode, abort: boolean): Promise<string> {
  const peer = await startRecorder(caller.reply, mode);
  const controller = new AbortController();
  try {
    const settle = caller.call({ base: `${peer.origin}${PATH}`, ...(abort ? { signal: controller.signal } : {}) }).then(
      () => "settles",
      () => "settles",
    );
    if (abort) setTimeout(() => controller.abort(), ABORT_MS);
    return await Promise.race([settle, tick(SETTLE_MS).then(() => "never settles")]);
  } finally {
    await peer.close();
  }
}

/** The control of the stall sweeps: the peer gives the whole reply. */
const settleControl = (caller: HttpCaller): SweepCase => ({ detail: "control: the whole reply", control: true, expected: ["settles"], call: async () => [await stalled(caller, "reply", false)] });

/** The clients with a time-out in `http-callers.ts` in place of a signal. */
const TIMED: readonly string[] = ["@opentelemetry/exporter-trace-otlp-proto", "ethers", "viem"];

/** The clients that use `node:http`. Each other client uses `fetch`. */
const NODE_HTTP: readonly string[] = ["@aws-sdk/client-s3", "@connectrpc/connect-node", "@opentelemetry/exporter-trace-otlp-proto", "ethers", "tus-js-client"];

/** The stalls of a reply. */
const STALLS = { "before headers": "stall before headers", "mid-body": "stall mid-body" } as const satisfies Readonly<Record<string, PeerMode>>;

/** The targets of C046: a call ends after an abort or a time-out, and after a cut of the body. */
export const stalledCallTargets: readonly ValueTarget[] = httpCallers
  .filter((caller) => caller.takes.includes("signal") || TIMED.includes(caller.package))
  .map((caller) => {
    const abort = caller.takes.includes("signal");
    const transport = NODE_HTTP.includes(caller.package) ? "node xhr" : "fetch";
    return sweepTarget(caller.package, "stalled-calls", [
      settleControl(caller),
      ...Object.entries(STALLS).map(
        ([stall, mode]): SweepCase => ({
          dims: { control: abort ? "abort signal" : "timeout option", stall, transport },
          detail: `${abort ? "abort signal" : "timeout option"} | ${mode}`,
          expected: ["settles"],
          call: async () => [await stalled(caller, mode, abort)],
        }),
      ),
      { dims: { stall: "cut mid-body", transport }, detail: "cut mid-body", expected: ["settles"], call: async () => [await stalled(caller, "cut mid-body", false)] },
    ]);
  });

/** The targets of C007: a call settles when its connection ends before the reply. */
export const droppedCallTargets: readonly ValueTarget[] = httpCallers.map((caller) =>
  sweepTarget(caller.package, "dropped-calls", [
    settleControl(caller),
    { dims: { cause: "socket closes before the reply" }, detail: "the connection ends before the headers", expected: ["settles"], call: async () => [await stalled(caller, "cut before headers", false)] },
  ]),
);

/** The error bodies of C033, by the name of the catalog. */
const ERROR_BODIES = { empty: "", null: "null", false: "false", 0: "0", '""': '""' } as const;

/** This function gives the reply 500 with the JSON text `body`. */
const failedReply = (body: string): PeerReply => ({ status: 500, headers: { "content-type": "application/json" }, body });

/** The targets of C033: a reply 500 rejects the call for each body. `aws4fetch` is not here: it gives the `Response`, as `fetch` does. */
export const failedReplyTargets: readonly ValueTarget[] = httpCallers
  .filter((caller) => caller.package !== "aws4fetch")
  .map((caller) =>
    sweepTarget(caller.package, "failed-replies", [
      acceptedControl(caller),
      ...Object.entries(ERROR_BODIES).map(
        ([name, body]): SweepCase => ({
          dims: { body: name, status: "500" },
          detail: `a reply 500 with the body ${name}`,
          expected: ["rejects an Error"],
          call: async () => {
            const peer = await startRecorder(failedReply(body));
            try {
              return [await settleText(() => caller.call({ base: `${peer.origin}${PATH}` }))];
            } finally {
              await peer.close();
            }
          },
        }),
      ),
    ]),
  );

/** The code of the refused connection. */
const REFUSED = "ECONNREFUSED";

/** The targets of C003: the error of a refused connection has the code of the refusal in its message or in its cause. */
export const refusedCauseTargets: readonly ValueTarget[] = httpCallers.map((caller) =>
  sweepTarget(caller.package, "refused-cause", [
    acceptedControl(caller),
    {
      dims: { state: "before connect", step: "catch-all drops the error" },
      detail: "a refused connection",
      expected: [`the cause ${REFUSED}`],
      call: async () => {
        // A peer that closed gives a port with no listener.
        const peer = await startRecorder(caller.reply);
        await peer.close();
        const failed = await rejection(() => caller.call({ base: `${peer.origin}${PATH}` }));
        if (failed === undefined) return ["resolves"];
        const text = causeText(failed.error);
        return [text.includes(REFUSED) ? `the cause ${REFUSED}` : `no cause in: ${text}`];
      },
    },
  ]),
);

/** The rejected values of C009, by the name of the catalog. */
const REJECTED: readonly (readonly [string, unknown])[] = [
  ["undefined", undefined],
  ["null", null],
  ["0", 0],
  ["a string", "rig cause"],
];

/**
 * The targets of C009: a `fetch` function of the app that rejects with a value that is not an `Error`. `graphql-request`
 * and `throwOnError()` of `@supabase/postgrest-js` are not here: they give the rejected value of the app with no change,
 * as a wrapper of `fetch` does.
 */
export const rejectedFetchTargets: readonly ValueTarget[] = callersOf(["fetch"], ["graphql-request", "@supabase/postgrest-js"]).map((caller) => {
  const rejecting = (value: unknown) => async (): Promise<readonly string[]> => [await settleText(() => caller.call({ base: `http://peer.invalid${PATH}`, fetch: () => Promise.reject(value) }))];
  return sweepTarget(caller.package, "rejected-fetch", [
    { dims: { source: "transport send" }, detail: "control: fetch rejects with an Error", control: true, expected: ["rejects an Error"], call: rejecting(new Error("rig cause")) },
    ...REJECTED.map(([name, value]): SweepCase => ({ dims: { source: "transport send", value: name }, detail: `fetch rejects with ${name}`, expected: ["rejects an Error"], call: rejecting(value) })),
  ]);
});

/** The targets of C043 with GraphQL variables: a falsy variable is in the request. */
export const falsyVariableTargets: readonly ValueTarget[] = callersOf(["variables"]).map((caller) => {
  const variable = (value: unknown) => async (): Promise<readonly string[]> => {
    const body = JSON.parse((await requestsOf(caller, { variables: { v: value } }))[0]?.body ?? "{}") as { readonly variables?: Readonly<Record<string, unknown>> };
    return [`v ${jsonText(body.variables?.["v"])}`];
  };
  return sweepTarget(caller.package, "falsy-variables", [
    { dims: { slot: "option" }, detail: "control: the variable a", control: true, expected: [`v ${jsonText("a")}`], call: variable("a") },
    ...(["", 0, false, null] as const).map((value): SweepCase => ({ dims: { slot: "option", value: falsyName(value) }, detail: `the variable ${falsyName(value)}`, expected: [`v ${jsonText(value)}`], call: variable(value) })),
  ]);
});

/** The replies whose message is empty, so its field `value` has the default `""`. */
const EMPTY_REPLIES: Readonly<Record<string, Uint8Array>> = {
  "@connectrpc/connect-node": new Uint8Array(),
  "@connectrpc/connect-web": new Uint8Array(),
  "@protobuf-ts/grpcweb-transport": concatBytes([envelope(0, new Uint8Array()).bytes, grpcWebTrailer({ "grpc-status": "0" })]),
};

/** The targets of C043 with an empty message: a reply with the default value gives `""`, not a missing value. */
export const emptyReplyTargets: readonly ValueTarget[] = httpCallers.flatMap((caller) => {
  const body = EMPTY_REPLIES[caller.package];
  if (body === undefined) return [];
  const result = (reply: PeerReply) => async (): Promise<readonly string[]> => {
    const peer = await startRecorder(reply);
    try {
      return [`value ${jsonText(await caller.call({ base: `${peer.origin}${PATH}` }))}`];
    } finally {
      await peer.close();
    }
  };
  return [
    sweepTarget(caller.package, "empty-replies", [
      { dims: { slot: "result" }, detail: "control: the value a", control: true, expected: [`value ${jsonText("a")}`], call: result(caller.reply) },
      { dims: { slot: "result", value: "''" }, detail: "a message with no field", expected: [`value ${jsonText("")}`], call: result({ ...caller.reply, body }) },
    ]),
  ];
});
