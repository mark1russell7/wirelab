/**
 * The option targets of C042: one option of a call in two call forms. Each case gives the value of the reference. The
 * reference is the value that the other form of the call gives, or the value of the option of the caller.
 */
import { AwsClient } from "aws4fetch";
import { GraphQLClient, type RequestMiddleware, type ResponseMiddleware } from "graphql-request";
import PartySocket from "partysocket";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each call in memory, in milliseconds. */
const LIMIT_MS = 5_000;

/** This function gives a case whose call gives its values, or throws. */
function caseOf(
  dims: Readonly<Record<string, string>>,
  detail: string,
  expected: readonly string[],
  call: () => Promise<readonly string[]> | readonly string[],
  control = false,
): ValueCase {
  return { dims, detail, ...(control ? { control: true } : {}), expected, run: () => outcomeOf(async () => call(), LIMIT_MS) };
}

/** The URL of the GraphQL server of the cases. The fetch in memory answers it, so no case opens a socket. */
const GRAPHQL_URL = "http://rig.invalid/graphql";

/** The mutation of the cases. A server that obeys GraphQL over HTTP accepts a mutation only with POST. */
const MUTATION = "mutation { x }";

/** The query with one variable of the `variables` cases. */
const QUERY = "query Q($a: Int) { x(a: $a) }";

/**
 * This function gives a fetch in memory that writes the method of each request to `seen`. It makes a WHATWG `Request`
 * from the input first, as `fetch` does, so an init that `fetch` refuses throws here too. The reply is one result for
 * each operation of the body.
 */
function memoryFetch(seen: string[]): (url: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const request = new Request(url, init);
    seen.push(request.method);
    const body: unknown = request.method === "POST" ? JSON.parse(await request.text()) : null;
    const one = { data: { x: 1 } };
    const reply = Array.isArray(body) ? body.map(() => one) : one;
    return new Response(JSON.stringify(reply), { headers: { "content-type": "application/json" } });
  };
}

/** This function gives the values of the methods of the requests of a call: one line for each request. */
const methodLines = (seen: readonly string[]): readonly string[] => (seen.length === 0 ? ["no request"] : seen.map((one) => `method ${one}`));

/** This function gives the line of the variables that the response middleware gets. */
const variablesLine = (variables: unknown): string => `variables ${JSON.stringify(variables) ?? "undefined"}`;

/** This function gives a client of the cases with the fetch in memory and the options of the case. */
function graphqlClient(seen: string[], options: { readonly method?: "GET" | "POST"; readonly excludeOperationName?: boolean; readonly responseMiddleware?: ResponseMiddleware; readonly requestMiddleware?: RequestMiddleware } = {}): GraphQLClient {
  return new GraphQLClient(GRAPHQL_URL, { fetch: memoryFetch(seen), ...options });
}

/** This function makes a call with a response middleware and gives the line of the variables that the middleware got. */
async function middlewareVariables(call: (client: GraphQLClient) => Promise<unknown>): Promise<readonly string[]> {
  let got: unknown = "no call";
  const client = graphqlClient([], {
    responseMiddleware: (_response, request) => {
      got = request.variables;
    },
  });
  await call(client);
  return [variablesLine(got)];
}

/**
 * The target `graphql-request/option-forms`. A mutation goes with POST in each call form, also with the method GET of
 * the client. The response middleware gets the variables of the call in each call form.
 */
export const graphqlRequestOptionsTarget: ValueTarget = {
  id: "graphql-request/option-forms",
  package: "graphql-request",
  version: "7.4.0",
  cases: [
    caseOf({ form: "positional args", option: "method" }, "method | request() of a mutation, method GET", ["method POST"], async () => {
      const seen: string[] = [];
      await graphqlClient(seen, { method: "GET" }).request(MUTATION);
      return methodLines(seen);
    }, true),
    caseOf({ form: "positional args", option: "method" }, "method | request() of a mutation, method GET, excludeOperationName", ["method POST"], async () => {
      const seen: string[] = [];
      await graphqlClient(seen, { method: "GET", excludeOperationName: true }).request(MUTATION);
      return methodLines(seen);
    }),
    caseOf({ form: "batch", option: "method" }, "method | batchRequests() of a mutation, method POST", ["method POST"], async () => {
      const seen: string[] = [];
      await graphqlClient(seen).batchRequests([{ document: MUTATION }]);
      return methodLines(seen);
    }, true),
    caseOf({ form: "batch", option: "method" }, "method | batchRequests() of a mutation, method GET", ["method POST"], async () => {
      const seen: string[] = [];
      await graphqlClient(seen, { method: "GET" }).batchRequests([{ document: MUTATION }]);
      return methodLines(seen);
    }),
    caseOf({ form: "options object", option: "variables" }, "variables | request() with an options object", [variablesLine({ a: 1 })], () =>
      middlewareVariables((client) => client.request({ document: QUERY, variables: { a: 1 } })), true),
    caseOf({ form: "positional args", option: "variables" }, "variables | rawRequest() with positional args", [variablesLine({ a: 1 })], () =>
      middlewareVariables((client) => client.rawRequest(QUERY, { a: 1 })), true),
    caseOf({ form: "options object", option: "variables" }, "variables | rawRequest() with an options object", [variablesLine({ a: 1 })], () =>
      middlewareVariables((client) => client.rawRequest({ query: QUERY, variables: { a: 1 } }))),
  ],
};

/** The object URL of the `aws4fetch` cases. `sign` makes no request, so no case opens a socket. */
const OBJECT_URL = "https://rig-bucket.s3.us-east-1.amazonaws.com/key";

/** This function gives a client of the cases. The keys are the example keys of the AWS documents. */
const awsClient = (): AwsClient => new AwsClient({ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", service: "s3", region: "us-east-1" });

/** This function signs a request with a signal, aborts the signal, and gives the line of the signal of the signed request. */
async function abortLines(sign: (signal: AbortSignal) => Promise<Request>): Promise<readonly string[]> {
  const controller = new AbortController();
  const signed = await sign(controller.signal);
  controller.abort();
  return [`aborted ${String(signed.signal.aborted)}`];
}

/**
 * The target `aws4fetch/sign`. A `Request` input gives the request of a URL with the same init: the same method, the
 * same redirect mode and the same signal.
 */
export const aws4fetchSignTarget: ValueTarget = {
  id: "aws4fetch/sign",
  package: "aws4fetch",
  version: "1.0.20",
  cases: [
    ...(["GET", "HEAD"] as const).flatMap((method) => [
      caseOf({ form: "options object", option: "method" }, `method | a URL and an init, ${method} with Content-Type`, [`method ${method}`], async () => {
        const signed = await awsClient().sign(OBJECT_URL, { method, headers: { "content-type": "text/plain" } });
        return [`method ${signed.method}`];
      }, true),
      caseOf({ form: "Request input", option: "method" }, `method | a Request, ${method} with no Content-Type`, [`method ${method}`], async () => {
        const signed = await awsClient().sign(new Request(OBJECT_URL, { method }));
        return [`method ${signed.method}`];
      }, true),
      caseOf({ form: "Request input", option: "method" }, `method | a Request, ${method} with Content-Type`, [`method ${method}`], async () => {
        const signed = await awsClient().sign(new Request(OBJECT_URL, { method, headers: { "content-type": "text/plain" } }));
        return [`method ${signed.method}`];
      }),
    ]),
    caseOf({ form: "options object", option: "redirect" }, "redirect | a URL and an init, redirect manual", ["redirect manual"], async () => {
      const signed = await awsClient().sign(OBJECT_URL, { redirect: "manual" });
      return [`redirect ${signed.redirect}`];
    }, true),
    caseOf({ form: "Request input", option: "redirect" }, "redirect | a Request, redirect manual", ["redirect manual"], async () => {
      const signed = await awsClient().sign(new Request(OBJECT_URL, { redirect: "manual" }));
      return [`redirect ${signed.redirect}`];
    }),
    caseOf({ form: "options object", option: "signal" }, "signal | a URL and an init, abort after sign", ["aborted true"], () =>
      abortLines((signal) => awsClient().sign(OBJECT_URL, { signal })), true),
    caseOf({ form: "Request input", option: "signal" }, "signal | a Request, abort after sign", ["aborted true"], () =>
      abortLines((signal) => awsClient().sign(new Request(OBJECT_URL, { signal })))),
  ],
};

/** The host of the `partysocket` cases. Each socket starts closed, so no case opens a socket. */
const PARTY_HOST = "rig.invalid";

/** This function makes a closed socket, gives it to `use`, and closes it at the end. */
function withSocket(options: { readonly room: string; readonly path?: string; readonly id?: string; readonly party?: string }, use: (socket: PartySocket) => readonly string[]): readonly string[] {
  const socket = new PartySocket({ host: PARTY_HOST, startClosed: true, ...options });
  try {
    return use(socket);
  } finally {
    socket.close();
  }
}

/** This function gives the room URL of a socket that the constructor makes with `options`: the reference of a case. */
const roomUrlOf = (options: { readonly room: string; readonly path?: string; readonly party?: string }): string => withSocket(options, (socket) => [`url ${socket.roomUrl}`])[0] ?? "none";

/**
 * The target `partysocket/update-properties`. After `updateProperties`, a socket has the room URL of a socket that the
 * constructor makes with the merged options, and it keeps its id.
 */
export const partysocketUpdateTarget: ValueTarget = {
  id: "partysocket/update-properties",
  package: "partysocket",
  version: "1.3.0",
  cases: [
    caseOf({ form: "updateProperties", option: "path" }, "path | made with no path, new room", [roomUrlOf({ room: "b" })], () =>
      withSocket({ room: "a" }, (socket) => {
        socket.updateProperties({ room: "b" });
        return [`url ${socket.roomUrl}`];
      }), true),
    caseOf({ form: "updateProperties", option: "path" }, "path | made with a path, new room and the same path", [roomUrlOf({ room: "b", path: "x" })], () =>
      withSocket({ room: "a", path: "x" }, (socket) => {
        socket.updateProperties({ room: "b", path: "x" });
        return [`url ${socket.roomUrl}`];
      }), true),
    caseOf({ form: "updateProperties", option: "path" }, "path | made with a path, new room", [roomUrlOf({ room: "b", path: "x" })], () =>
      withSocket({ room: "a", path: "x" }, (socket) => {
        socket.updateProperties({ room: "b" });
        return [`url ${socket.roomUrl}`];
      })),
    caseOf({ form: "updateProperties" }, "merge | one call, new party", [roomUrlOf({ room: "a", party: "p2" })], () =>
      withSocket({ room: "a" }, (socket) => {
        socket.updateProperties({ party: "p2" });
        return [`url ${socket.roomUrl}`];
      }), true),
    caseOf({ form: "updateProperties" }, "merge | new party, then new room", [roomUrlOf({ room: "b", party: "p2" })], () =>
      withSocket({ room: "a" }, (socket) => {
        socket.updateProperties({ party: "p2" });
        socket.updateProperties({ room: "b" });
        return [`url ${socket.roomUrl}`];
      })),
    caseOf({ form: "updateProperties", option: "id" }, "id | made with an id, new room", ["id kept"], () =>
      withSocket({ room: "a", id: "k1" }, (socket) => {
        socket.updateProperties({ room: "b" });
        return [socket.id === "k1" ? "id kept" : "a new id"];
      }), true),
    caseOf({ form: "updateProperties", option: "id" }, "id | made with no id, new room", ["id kept"], () =>
      withSocket({ room: "a" }, (socket) => {
        const before = socket.id;
        socket.updateProperties({ room: "b" });
        return [socket.id === before ? "id kept" : "a new id"];
      })),
  ],
};

/** Each target of C042, in the order of the report. */
export const optionFormTargets: readonly ValueTarget[] = [graphqlRequestOptionsTarget, aws4fetchSignTarget, partysocketUpdateTarget];
