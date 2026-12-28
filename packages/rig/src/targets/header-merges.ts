/**
 * The header merge targets of C041: a client has headers of its own, and a call adds or replaces a header. HTTP header
 * names are case-insensitive, and a caller can give headers in each form of `HeadersInit`. A scripted peer records the
 * request, and each case gives the header fields that the peer read.
 */
import { startScriptedServer, type ScriptedReply } from "@mark1russell7/rigor-testkit/http";
import { PostgrestClient } from "@supabase/postgrest-js";
import { GraphQLClient } from "graphql-request";
import { outcomeOf, type Outcome } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit in ms of one call. */
const LIMIT_MS = 5_000;

/** The header form of a case: a value of the dimension `headers` of C041. */
type Form = "plain object" | "Headers instance" | "array" | "function";

/** The replies of the scripted peer: a GraphQL result, and the rows of PostgREST with their count. */
const GRAPHQL: ScriptedReply = { status: 200, fields: { "content-type": "application/json" }, body: JSON.stringify({ data: { a: 1 } }) };
const ROWS: ScriptedReply = { status: 200, fields: { "content-type": "application/json", "content-range": "0-0/1" }, body: "[]" };

/** This function makes a call to a scripted peer that answers `reply`, and gives the lines of the request that the peer read. */
function requestLines(path: string, reply: ScriptedReply, call: (url: string) => Promise<unknown>, lines: (fields: Readonly<Record<string, string>>) => string[]): Promise<Outcome> {
  return outcomeOf(async () => {
    const server = await startScriptedServer({ routes: ["GET", "HEAD", "POST"].map((method) => ({ method, path, replies: [reply] })) });
    try {
      await call(server.url);
      const [request] = server.requests;
      return request === undefined ? ["no request"] : lines(request.fields);
    } finally {
      await server.close();
    }
  }, LIMIT_MS);
}

/** This function gives the preferences of the header `Prefer`, in the order of their text. The order in the header has no meaning. */
export function preferences(fields: Readonly<Record<string, string>>): string[] {
  return (fields["prefer"] ?? "")
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "")
    .sort();
}

/** The preference of the client in each case of `postgrest-js`: PostgREST rolls the transaction of the call back. */
const ROLLBACK = "tx=rollback";

/** The calls of `postgrest-js`, each with the preferences that the call adds. `rpc` with a count or with `head` and an object argument has the fault. */
const CALLS: readonly { readonly what: string; readonly adds: readonly string[]; readonly control?: boolean; readonly path: string; readonly call: (client: PostgrestClient) => PromiseLike<unknown> }[] = [
  { what: "from().select() with a count", adds: ["count=exact"], control: true, path: "/t", call: (client) => client.from("t").select("*", { count: "exact" }) },
  { what: "rpc() with no option", adds: [], control: true, path: "/rpc/f", call: (client) => client.rpc("f", { a: 1 }) },
  { what: "rpc() with a count", adds: ["count=exact"], path: "/rpc/f", call: (client) => client.rpc("f", { a: 1 }, { count: "exact" }) },
  { what: "rpc() with head and an object argument", adds: ["return=minimal"], path: "/rpc/f", call: (client) => client.rpc("f", { a: { b: 1 } }, { head: true }) },
];

/** The client headers of `postgrest-js` with the preference `ROLLBACK`, in each form that the cases use. */
const PREFER_FORMS: readonly (readonly [Form, () => ConstructorParameters<typeof Headers>[0]])[] = [
  ["plain object", () => ({ Prefer: ROLLBACK })],
  ["Headers instance", () => new Headers({ Prefer: ROLLBACK })],
];

/** The target of `@supabase/postgrest-js`: each call keeps the preferences of the client headers (F0174). */
export const postgrestPreferTarget: ValueTarget = {
  id: "postgrest-js/prefer-merge",
  package: "@supabase/postgrest-js",
  version: "2.119.2",
  cases: CALLS.flatMap((one) =>
    PREFER_FORMS.map(
      ([form, headers]): ValueCase => ({
        dims: { headers: form, name: "Prefer" },
        detail: `Prefer of the client | ${form} | ${one.what}`,
        ...(one.control === true ? { control: true } : {}),
        expected: [ROLLBACK, ...one.adds].sort(),
        run: () => requestLines(one.path, ROWS, async (url) => one.call(new PostgrestClient(url, { headers: headers() as Record<string, string> })), preferences),
      }),
    ),
  ),
};

/** This function gives the values of the header `authorization` and of the client header `x-app`. */
const authLines = (fields: Readonly<Record<string, string>>): string[] => [`authorization ${fields["authorization"] ?? "none"}`, `x-app ${fields["x-app"] ?? "none"}`];

/** The lines of a request that has the new token and keeps the other header of the client. */
const NEW_TOKEN = ["authorization Bearer new", "x-app 1"];

/** This function gives the headers `entries` in the form `form`. */
function inForm(form: Form, entries: Readonly<Record<string, string>>): Record<string, string> | Headers | [string, string][] | (() => Record<string, string>) {
  switch (form) {
    case "plain object":
      return { ...entries };
    case "Headers instance":
      return new Headers(entries);
    case "array":
      return Object.entries(entries);
    case "function":
      return () => ({ ...entries });
  }
}

/** The version of `graphql-request` in the rig. */
const GRAPHQL_REQUEST = { package: "graphql-request", version: "7.4.0" } as const;

/** The target of `setHeader` of `graphql-request`: the requests after the call have the header (F0180). */
export const graphqlSetHeaderTarget: ValueTarget = {
  id: "graphql-request/set-header",
  ...GRAPHQL_REQUEST,
  cases: (["plain object", "Headers instance", "array", "function"] as const).map((form) => ({
    dims: { headers: form },
    detail: `setHeader | client headers as ${form}`,
    ...(form === "plain object" ? { control: true } : {}),
    expected: NEW_TOKEN,
    run: () =>
      requestLines(
        "/graphql",
        GRAPHQL,
        (url) => {
          const client = new GraphQLClient(`${url}/graphql`, { headers: inForm(form, { "x-app": "1" }) });
          client.setHeader("authorization", "Bearer new");
          return client.request("{ a }");
        },
        authLines,
      ),
  })),
};

/** The header sets of the request cases: the form and the name of the client header, then those of the request header. */
const REQUEST_CASES: readonly { readonly client: readonly [Form, string]; readonly request: readonly [Exclude<Form, "function">, string]; readonly control?: boolean }[] = [
  { client: ["plain object", "Authorization"], request: ["plain object", "Authorization"], control: true },
  { client: ["Headers instance", "Authorization"], request: ["Headers instance", "Authorization"], control: true },
  { client: ["plain object", "Authorization"], request: ["plain object", "authorization"] },
  { client: ["plain object", "Authorization"], request: ["Headers instance", "Authorization"] },
  { client: ["plain object", "Authorization"], request: ["array", "authorization"] },
  { client: ["Headers instance", "Authorization"], request: ["plain object", "Authorization"] },
  { client: ["array", "Authorization"], request: ["plain object", "authorization"] },
  { client: ["function", "Authorization"], request: ["plain object", "authorization"] },
];

/** The target of the request headers of `graphql-request`: a request header replaces the client header of its name (F0181). */
export const graphqlRequestHeaderTarget: ValueTarget = {
  id: "graphql-request/request-header",
  ...GRAPHQL_REQUEST,
  cases: REQUEST_CASES.map(({ client, request, control }) => ({
    dims: { headers: control === true ? client[0] : request[0], name: "Authorization vs authorization" },
    detail: `request header | client ${client[1]} as ${client[0]} | request ${request[1]} as ${request[0]}`,
    ...(control === true ? { control } : {}),
    expected: NEW_TOKEN,
    run: () =>
      requestLines(
        "/graphql",
        GRAPHQL,
        (url) =>
          new GraphQLClient(`${url}/graphql`, { headers: inForm(client[0], { [client[1]]: "Bearer old", "x-app": "1" }) }).request(
            "{ a }",
            {},
            inForm(request[0], { [request[1]]: "Bearer new" }) as Record<string, string> | Headers | [string, string][],
          ),
        authLines,
      ),
  })),
};

/** Each header merge target of C041. */
export const headerMergeTargets: readonly ValueTarget[] = [postgrestPreferTarget, graphqlSetHeaderTarget, graphqlRequestHeaderTarget];
