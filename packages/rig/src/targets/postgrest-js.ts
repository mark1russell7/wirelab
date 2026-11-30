/**
 * The reply targets of `@supabase/postgrest-js`. A target sends one select to a scripted server: a GET with rows, or a
 * HEAD that counts the rows. The select uses `throwOnError()`, so the outcome is an error only when the client throws.
 */
import { startScriptedServer, type ScriptedReply } from "@mark1russell7/rigor-testkit/http";
import { PostgrestClient, PostgrestError } from "@supabase/postgrest-js";
import { outcomeOf, type Outcome } from "../outcome.ts";
import type { ReplyTarget, TypeTarget } from "./target.ts";

/** The version of `@supabase/postgrest-js` in the rig. */
const VERSION = "2.119.2";

/** The time limit in ms of one call. */
const limitMs = 5_000;

/** This function sends one select of `orders`, with `head` for a count with HEAD, and gives the outcome. */
async function selectWith(head: boolean, reply: ScriptedReply): Promise<Outcome> {
  const server = await startScriptedServer({ routes: [{ method: head ? "HEAD" : "GET", path: "/orders", replies: [reply] }] });
  try {
    const client = new PostgrestClient(server.url);
    return await outcomeOf(async () => {
      const result = await client
        .from("orders")
        .select("*", head ? { count: "exact", head: true } : {})
        .throwOnError();
      return [JSON.stringify({ status: result.status, data: result.data ?? null, count: result.count ?? null })];
    }, limitMs);
  } finally {
    await server.close();
  }
}

/** The target of a select with GET. */
export const postgrestSelectTarget: ReplyTarget = {
  id: "postgrest-js/select",
  package: "@supabase/postgrest-js",
  version: VERSION,
  protocol: "postgrest",
  call: "unary",
  reply: (reply) => selectWith(false, reply),
};

/** The target of a count with HEAD. */
export const postgrestHeadTarget: ReplyTarget = { ...postgrestSelectTarget, id: "postgrest-js/count-head", reply: (reply) => selectWith(true, reply) };

/** Each reply target of `@supabase/postgrest-js`. */
export const postgrestReplyTargets: readonly ReplyTarget[] = [postgrestSelectTarget, postgrestHeadTarget];

/** The reply of a failed select: the status 400 with the JSON error of PostgREST. */
const FAILURE: ScriptedReply = {
  status: 400,
  fields: { "content-type": "application/json" },
  body: JSON.stringify({ message: "bad", code: "PGRST100", details: null, hint: null }),
};

/** This function sends a select that fails, and tells if its error is an instance of `PostgrestError`. */
const errorIsClass = (throwOnError: boolean) => async (): Promise<unknown> => {
  const server = await startScriptedServer({ routes: [{ method: "GET", path: "/orders", replies: [FAILURE] }] });
  try {
    const query = new PostgrestClient(server.url).from("orders").select("*");
    if (!throwOnError) return (await query).error instanceof PostgrestError;
    try {
      await query.throwOnError();
      return "no throw";
    } catch (error) {
      return error instanceof PostgrestError;
    }
  } finally {
    await server.close();
  }
};

/** The module of a class case: the declared type of the error of a failed result is the class `PostgrestError`. */
const classSource = (value: string): string =>
  `import type { PostgrestError, PostgrestResponseFailure } from "@supabase/postgrest-js";\nexport const value: PostgrestResponseFailure["error"] extends PostgrestError ? true : false = ${value};\n`;

/**
 * The type target of `@supabase/postgrest-js`. F0175 is the known instance. The declared type of the error of a failed
 * result is the class `PostgrestError`, but the result has a plain object.
 */
export const postgrestTypesTarget: TypeTarget = {
  id: "postgrest-js/types",
  package: "@supabase/postgrest-js",
  version: VERSION,
  cases: [
    {
      fault: "plain object for a class",
      control: true,
      detail: "error instanceof PostgrestError for the error that throwOnError() throws on a failed select",
      observe: errorIsClass(true),
      source: classSource,
    },
    {
      fault: "plain object for a class",
      detail: "error instanceof PostgrestError for the error of the result of a failed select",
      observe: errorIsClass(false),
      source: classSource,
    },
  ],
};
