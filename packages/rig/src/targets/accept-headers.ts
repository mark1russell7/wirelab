/**
 * The targets of C040: the Accept field of the first request of a GraphQL client. Each case starts one query against a
 * `fetch` in memory, and reads the Accept field of the request. GraphQL over HTTP gives one value for this field.
 */
import { Client, fetchExchange } from "@urql/core";
import { createClient } from "graphql-http";
import { GraphQLClient } from "graphql-request";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 5_000;

/** The value of the Accept field that GraphQL over HTTP recommends for a client. */
export const SPEC_ACCEPT = "application/graphql-response+json, application/json;q=0.9";

/** The URL of each client. The `fetch` in memory answers each request, so no request leaves the process. */
const URL = "http://peer.invalid/graphql";

/** The query of each case. */
const QUERY = "{ a }";

/** The kinds of client of the class. Each one is a value of the dimension `client` of the catalog. */
export type ClientKind = "default" | "caller headers given";

/** The Accept field of each request that a `fetch` in memory got, in the order of the requests. */
type Seen = string[];

/**
 * This function gives a `fetch` in memory that keeps the Accept field of each request in `seen`. It answers each request
 * with a GraphQL result in the media type `application/graphql-response+json`.
 */
function memoryFetch(seen: Seen): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    seen.push(headers.get("accept") ?? "absent");
    return Promise.resolve(new Response(JSON.stringify({ data: { a: 1 } }), { status: 200, headers: { "Content-Type": "application/graphql-response+json" } }));
  };
}

/** This function gives the Accept field of the first request in `seen`. */
function firstAccept(seen: Seen): readonly string[] {
  return [`accept ${seen[0] ?? "no request"}`];
}

/** This function gives the case of `call` for the client kind `client`. */
function acceptCase(client: ClientKind, expected: readonly string[], call: () => Promise<readonly string[]>, control = false): ValueCase {
  return {
    dims: { client, header: "Accept" },
    detail: `${client} | Accept`,
    ...(control ? { control: true } : {}),
    expected,
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/** The values of a client that sends the value of GraphQL over HTTP. */
const SPEC = [`accept ${SPEC_ACCEPT}`] as const;

/** The headers of the caller in each case of the kind `caller headers given`. */
const CALLER_HEADERS = { accept: SPEC_ACCEPT };

/** This function starts one query of a `createClient` client of `graphql-http`, and gives the first Accept field. */
async function httpAccept(client: ClientKind): Promise<readonly string[]> {
  const seen: Seen = [];
  const one = createClient({ url: URL, fetchFn: memoryFetch(seen), ...(client === "caller headers given" ? { headers: CALLER_HEADERS } : {}) });
  await new Promise<void>((resolve, reject) => {
    one.subscribe({ query: QUERY }, { next: () => undefined, error: reject, complete: resolve });
  });
  return firstAccept(seen);
}

/**
 * The target `graphql-http/accept`. `createClient` writes its Accept field after the headers of the caller. Thus no case
 * of this target passes, and the target has no control.
 */
export const graphqlHttpAcceptTarget: ValueTarget = {
  id: "graphql-http/accept",
  package: "graphql-http",
  version: "1.23.1",
  cases: [acceptCase("default", SPEC, () => httpAccept("default")), acceptCase("caller headers given", SPEC, () => httpAccept("caller headers given"))],
};

/** This function starts one request of a `GraphQLClient` of `graphql-request`, and gives the first Accept field. */
async function requestAccept(client: ClientKind): Promise<readonly string[]> {
  const seen: Seen = [];
  const one = new GraphQLClient(URL, { fetch: memoryFetch(seen), ...(client === "caller headers given" ? { headers: CALLER_HEADERS } : {}) });
  await one.request(QUERY);
  return firstAccept(seen);
}

/** The target `graphql-request/accept`. The caller can set its own Accept field, so the case with the headers of the caller is the control. */
export const graphqlRequestAcceptTarget: ValueTarget = {
  id: "graphql-request/accept",
  package: "graphql-request",
  version: "7.4.0",
  cases: [acceptCase("default", SPEC, () => requestAccept("default")), acceptCase("caller headers given", SPEC, () => requestAccept("caller headers given"), true)],
};

/** This function starts one query of a `Client` of `@urql/core` with only the fetch exchange, and gives the first Accept field. */
async function urqlAccept(client: ClientKind): Promise<readonly string[]> {
  const seen: Seen = [];
  const one = new Client({ url: URL, fetch: memoryFetch(seen), exchanges: [fetchExchange], ...(client === "caller headers given" ? { fetchOptions: { headers: CALLER_HEADERS } } : {}) });
  const result = await one.query(QUERY, {}).toPromise();
  if (result.error !== undefined) throw result.error;
  return firstAccept(seen);
}

/** The target `@urql/core/accept`. The caller can set `fetchOptions.headers`, so the case with the headers of the caller is the control. */
export const urqlAcceptTarget: ValueTarget = {
  id: "@urql/core/accept",
  package: "@urql/core",
  version: "6.0.3",
  cases: [acceptCase("default", SPEC, () => urqlAccept("default")), acceptCase("caller headers given", SPEC, () => urqlAccept("caller headers given"), true)],
};

/** The targets of C040, in the order of the report. */
export const acceptHeaderTargets: readonly ValueTarget[] = [graphqlHttpAcceptTarget, graphqlRequestAcceptTarget, urqlAcceptTarget];

/** The targets that have no control, each with its reason. */
export const NO_CONTROL: Readonly<Record<string, string>> = {
  "graphql-http/accept": "F0208: createClient writes its Accept field after the headers of the caller, so no case passes.",
};
