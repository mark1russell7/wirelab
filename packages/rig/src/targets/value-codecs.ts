/**
 * The targets of C028: a structured or special value is written with the wrong codec. Each case gives one value to a
 * client call, and a peer reads the value from the request. A correct client writes the value with its documented
 * encoding, so the peer reads the value that the app gave. A client that refuses the value with an error is also
 * correct, because it sends no value.
 */
import { createServer } from "node:http";
import { Subject } from "@microsoft/signalr";
import { PostgrestClient } from "@supabase/postgrest-js";
import { outcomeOf } from "../outcome.ts";
import { peerAddressOf, peerListen } from "../peer-route.ts";
import { NO_REQUEST } from "./raw-fields.ts";
import { firstInvocation, SIGNALR, type HubCall } from "./signalr.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 10_000;

/** The version of `@supabase/postgrest-js` in the rig. The release 2.119.0 of the findings has the same code. */
const POSTGREST_VERSION = "2.119.2";

/** The types of Postgres that the peer reads. */
export type PgType = "text" | "integer" | "text[]" | "integer[]" | "jsonb";

/**
 * This function is the reference parser of a Postgres array literal, for example `{a,"b c"}`. It gives the text of
 * each element, or undefined when the text is not an array literal. It reads no nested array.
 */
export function arrayLiteral(text: string): string[] | undefined {
  if (!text.startsWith("{") || !text.endsWith("}")) return undefined;
  const inner = text.slice(1, -1);
  if (inner === "") return [];
  const items: string[] = [];
  let at = 0;
  for (;;) {
    if (inner[at] === '"') {
      let item = "";
      at += 1;
      while (at < inner.length && inner[at] !== '"') {
        if (inner[at] === "\\") at += 1;
        item += inner[at] ?? "";
        at += 1;
      }
      if (inner[at] !== '"') return undefined;
      at += 1;
      items.push(item);
    } else {
      const end = inner.indexOf(",", at);
      const raw = inner.slice(at, end === -1 ? inner.length : end);
      if (raw === "" || /["{}\\]/.test(raw)) return undefined;
      items.push(raw);
      at = end === -1 ? inner.length : end;
    }
    if (at === inner.length) return items;
    if (inner[at] !== ",") return undefined;
    at += 1;
  }
}

/** This function tells if `text` is the text of an integer. */
const isInteger = (text: string): boolean => /^-?\d+$/.test(text);

/**
 * This function gives the value of the text `text` that Postgres reads for the type `type`, as JSON. A text that is not
 * a value of the type gives a mark that starts with `not`.
 */
export function pgValue(type: PgType, text: string): string {
  switch (type) {
    case "text":
      return JSON.stringify(text);
    case "integer":
      return isInteger(text) ? text : `not an integer ${text}`;
    case "text[]": {
      const items = arrayLiteral(text);
      return items === undefined ? `not an array literal ${text}` : JSON.stringify(items);
    }
    case "integer[]": {
      const items = arrayLiteral(text);
      return items === undefined || !items.every(isInteger) ? `not an array literal ${text}` : JSON.stringify(items.map(Number));
    }
    case "jsonb":
      try {
        return JSON.stringify(JSON.parse(text));
      } catch {
        return `not json ${text}`;
      }
  }
}

/** One request that the peer got. */
export interface PeerRequest {
  readonly method: string;
  readonly url: string;
  readonly body: string;
}

/**
 * This function starts an HTTP peer, gives its base URL to `call`, and waits for `call`. The peer answers each request
 * with the status 200 and an empty JSON array. The function gives the first request, or undefined when no request comes.
 * An error of `call` after a request is not a refusal, so the function then gives the request.
 */
async function firstRequest(call: (base: string) => Promise<unknown>): Promise<PeerRequest | undefined> {
  const requests: PeerRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push({ method: request.method ?? "", url: request.url ?? "", body: Buffer.concat(chunks).toString("utf8") });
      response.writeHead(200, { "content-type": "application/json" }).end("[]");
    });
  });
  const { host, port } = peerListen();
  await new Promise<void>((resolve) => server.listen(port, host, () => resolve()));
  try {
    try {
      await call(`http://${peerAddressOf(server).authority}`);
    } catch (error) {
      if (requests.length === 0) throw error;
    }
    return requests[0];
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** The columns of the table `docs` of the peer, and their types. */
const DOCS_COLUMNS: Readonly<Record<string, PgType>> = { status: "text", tags: "text[]", meta: "jsonb" };

/**
 * This function is the reference parser of the filters of a PostgREST request target. It gives one line for each query
 * pair other than `select`. The line has the column, the operator, and the value that Postgres reads for the column.
 */
export function filterLines(target: string): string[] {
  const url = new URL(target, "http://peer.invalid");
  return [...url.searchParams]
    .filter(([column]) => column !== "select")
    .map(([column, text]) => {
      const dot = text.indexOf(".");
      const operator = dot === -1 ? "" : text.slice(0, dot);
      const type = DOCS_COLUMNS[column];
      return `${column} ${operator} ${type === undefined ? `unknown column ${text}` : pgValue(type, text.slice(dot + 1))}`;
    });
}

/** This function gives the line of a correct client for one filter: the column, the operator and the JSON value. */
export const filterReference = (column: string, operator: string, value: unknown): string => `${column} ${operator} ${JSON.stringify(value)}`;

/** The JSON type of the column `meta`. */
type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

/** The schema of the peer: the table `docs` with a text column, a `text[]` column and a `jsonb` column. */
type Database = {
  public: {
    Tables: {
      docs: {
        Row: { id: number; status: string; tags: string[]; meta: Json };
        Insert: { id?: number; status: string; tags: string[]; meta: Json };
        Update: { id?: number; status?: string; tags?: string[]; meta?: Json };
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: { [_ in never]: never };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};

/** This function gives a select of the column `id` of the table `docs` on the peer at `base`. */
function docsQuery(base: string) {
  return new PostgrestClient<Database>(base).from("docs").select("id");
}

/** A select of the table `docs`, to which a case adds its filter. */
type DocsQuery = ReturnType<typeof docsQuery>;

/**
 * This function sends the select of `docs` with the filter of `filter` to a peer. It gives the filter lines of the
 * request, or `NO_REQUEST`. The select uses `throwOnError()`, so a refusal of the client is an error.
 */
async function docsFilterLines(filter: (query: DocsQuery) => DocsQuery): Promise<string[]> {
  const request = await firstRequest(async (base) => filter(docsQuery(base)).throwOnError());
  return request === undefined ? [NO_REQUEST] : filterLines(request.url);
}

/** This function makes one case of the target `postgrest-js/filter`. A bad case names its bad value. */
function filterCase(what: string, filter: (query: DocsQuery) => DocsQuery, expected: readonly string[], bad?: "object" | "array"): ValueCase {
  const slot = "query value";
  return {
    dims: bad === undefined ? { slot } : { slot, value: bad },
    detail: bad === undefined ? `${slot} | ${what}` : `${slot} | ${bad} | ${what}`,
    ...(bad === undefined ? { control: true } : {}),
    expected,
    run: () => outcomeOf(() => docsFilterLines(filter), LIMIT_MS),
  };
}

/** The array and the object of the cases of the filters. */
const TAGS = ["a", "b"];
const META = { plan: "pro" };

/**
 * The target `postgrest-js/filter`. The value type of `eq()`, `neq()` and `match()` is the type of the column. Thus a
 * `string[]` value type-checks for a `text[]` column, and an object for a `jsonb` column. The client writes the value as
 * a template string, so the peer reads `a,b` or `[object Object]` (F0173). `contains()` writes the same values with
 * their encodings, so its cases are the controls.
 */
export const postgrestFilterTarget: ValueTarget = {
  id: "postgrest-js/filter",
  package: "@supabase/postgrest-js",
  version: POSTGREST_VERSION,
  cases: [
    filterCase('eq("status", "open") on a text column', (query) => query.eq("status", "open"), [filterReference("status", "eq", "open")]),
    filterCase('contains("tags", ["a", "b"]) on a text[] column', (query) => query.contains("tags", TAGS), [filterReference("tags", "cs", TAGS)]),
    filterCase('contains("meta", { plan: "pro" }) on a jsonb column', (query) => query.contains("meta", META), [filterReference("meta", "cs", META)]),
    filterCase('eq("tags", ["a", "b"]) on a text[] column', (query) => query.eq("tags", TAGS), [filterReference("tags", "eq", TAGS)], "array"),
    filterCase('eq("meta", { plan: "pro" }) on a jsonb column', (query) => query.eq("meta", META), [filterReference("meta", "eq", META)], "object"),
    filterCase('neq("meta", { plan: "pro" }) on a jsonb column', (query) => query.neq("meta", META), [filterReference("meta", "neq", META)], "object"),
    filterCase('match({ tags: ["a", "b"] }) on a text[] column', (query) => query.match({ tags: TAGS }), [filterReference("tags", "eq", TAGS)], "array"),
  ],
};

/** The arguments of the function `search_items` of the peer, and their types. */
const RPC_ARGUMENTS: Readonly<Record<string, PgType>> = { n: "integer", ids: "integer[]", filter: "jsonb", rows: "jsonb" };

/**
 * This function is the reference parser of the arguments of a PostgREST function call. A request with a body gives the
 * JSON object of the body. A request with no body gives the query pairs, each read for the type of its argument. It
 * gives one line for each argument: the name and the value as JSON.
 */
export function rpcLines(request: PeerRequest): string[] {
  if (request.body !== "") {
    try {
      return Object.entries(JSON.parse(request.body) as Record<string, unknown>).map(([name, value]) => rpcReference(name, value));
    } catch {
      return [`body not json ${request.body}`];
    }
  }
  const url = new URL(request.url, "http://peer.invalid");
  return [...url.searchParams].map(([name, text]) => {
    const type = RPC_ARGUMENTS[name];
    return `argument ${name} ${type === undefined ? `unknown argument ${text}` : pgValue(type, text)}`;
  });
}

/** This function gives the line of a correct client for one argument: the name and the value as JSON. */
export const rpcReference = (name: string, value: unknown): string => `argument ${name} ${JSON.stringify(value)}`;

/** The options of a call of `rpc()`. */
export interface RpcOptions {
  readonly get?: boolean;
}

/**
 * This function calls the function `search_items` with `args` and `options` on a peer. It gives the argument lines of the
 * request, or `NO_REQUEST`. The call uses `throwOnError()`, so a refusal of the client is an error.
 */
export async function searchLines(args: Readonly<Record<string, unknown>>, options: RpcOptions): Promise<string[]> {
  const request = await firstRequest(async (base) => new PostgrestClient(base).rpc("search_items", { ...args }, { ...options }).throwOnError());
  return request === undefined ? [NO_REQUEST] : rpcLines(request);
}

/** This function makes one case of the target `postgrest-js/rpc`. A bad case names its bad value. */
function rpcCase(args: Readonly<Record<string, unknown>>, options: RpcOptions, bad?: "object" | "array"): ValueCase {
  const slot = "rpc GET argument";
  const what = `rpc("search_items", ${JSON.stringify(args)}${options.get === true ? ", { get: true }" : ""})`;
  return {
    dims: bad === undefined ? { slot } : { slot, value: bad },
    detail: bad === undefined ? `${slot} | ${what}` : `${slot} | ${bad} | ${what}`,
    ...(bad === undefined ? { control: true } : {}),
    expected: Object.entries(args).map(([name, value]) => rpcReference(name, value)),
    run: () => outcomeOf(() => searchLines(args, options), LIMIT_MS),
  };
}

/**
 * The target `postgrest-js/rpc`. With `get: true`, `rpc()` writes each argument into the query as a template string.
 * Thus an object argument becomes `[object Object]`, and an array of objects becomes `{[object Object]}` (F0172). A call
 * with no option `get` sends the same arguments as a JSON body, so it is a control.
 */
export const postgrestRpcTarget: ValueTarget = {
  id: "postgrest-js/rpc",
  package: "@supabase/postgrest-js",
  version: POSTGREST_VERSION,
  cases: [
    rpcCase({ n: 5 }, { get: true }),
    rpcCase({ ids: [1, 2] }, { get: true }),
    rpcCase({ filter: { status: "open" } }, {}),
    rpcCase({ filter: { status: "open" } }, { get: true }, "object"),
    rpcCase({ rows: [{ sku: "a" }] }, { get: true }, "array"),
  ],
};

/** One argument of a hub call: a plain number, or a stream (a `Subject` of `@microsoft/signalr`). */
export type HubArgument = number | "stream";

/**
 * This function makes the call `call` with the arguments `args` on a HubConnection. Each `stream` is a new `Subject`. It
 * gives the plain arguments and the count of stream ids of the invocation that the server gets, or `NO_REQUEST`.
 */
export async function hubLines(call: HubCall, args: readonly HubArgument[]): Promise<string[]> {
  const invocation = await firstInvocation(
    call,
    args.map((one) => (one === "stream" ? new Subject<number>() : one)),
  );
  return invocation === undefined ? [NO_REQUEST] : [`arguments ${JSON.stringify(invocation.arguments)}`, `streams ${String(invocation.streamIds.length)}`];
}

/** This function gives the lines of a correct client for `args`: the plain arguments and the count of streams. */
export const hubReference = (args: readonly HubArgument[]): string[] => [
  `arguments ${JSON.stringify(args.filter((one) => one !== "stream"))}`,
  `streams ${String(args.filter((one) => one === "stream").length)}`,
];

/** This function makes one case of the target `signalr/stream-arguments`. A bad case names its bad value. */
function hubCase(call: HubCall, args: readonly HubArgument[], bad?: "two adjacent streams"): ValueCase {
  const slot = "invoke argument";
  const what = `${call}("Upload", ${args.join(", ")})`;
  return {
    dims: bad === undefined ? { slot } : { slot, value: bad },
    detail: bad === undefined ? `${slot} | ${what}` : `${slot} | ${bad} | ${what}`,
    ...(bad === undefined ? { control: true } : {}),
    expected: hubReference(args),
    run: () => outcomeOf(() => hubLines(call, args), LIMIT_MS),
  };
}

/**
 * The target `signalr/stream-arguments`. `_replaceStreamingParams()` of HubConnection removes each stream argument with
 * `splice()`, but it does not go back one index. Thus of two adjacent streams, the client sends the second one as the
 * plain argument `{"observers":[]}` (F0100). Streams with a plain argument between them are controls.
 */
export const signalrStreamArgumentsTarget: ValueTarget = {
  id: "signalr/stream-arguments",
  ...SIGNALR,
  cases: [
    hubCase("invoke", ["stream"]),
    hubCase("invoke", [7, "stream"]),
    hubCase("invoke", ["stream", 7, "stream"]),
    hubCase("invoke", ["stream", "stream"], "two adjacent streams"),
    hubCase("send", ["stream", "stream"], "two adjacent streams"),
    hubCase("stream", ["stream", "stream"], "two adjacent streams"),
  ],
};

/** Each target of C028. */
export const valueCodecTargets: readonly ValueTarget[] = [postgrestFilterTarget, postgrestRpcTarget, signalrStreamArgumentsTarget];
