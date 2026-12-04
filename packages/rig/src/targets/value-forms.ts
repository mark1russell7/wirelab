/**
 * The targets of C039: a permitted value form of the spec. Each case gives a client one value in a permitted form,
 * and gives the value that the client read, or its error. The control of each target gives the usual form of the value.
 */
import { createClient } from "graphql-http";
import protobuf from "protobufjs";
import { errorMessage } from "@mark1russell7/text";
import { outcomeOf } from "../outcome.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 5_000;

/** This function gives the first line of the message of `error`, after the word `error`. */
function errorLine(error: unknown): string {
  return `error ${errorMessage(error).split("\n")[0] ?? ""}`;
}

/** The field of the catalog that each case reads. */
type Field = "content-type" | "number literal";

/**
 * This function gives the case of `call`. A control has only the dimension `field`, because the catalog names only the
 * forms that a client rejects.
 */
function formCase(field: Field, form: string | undefined, what: string, expected: readonly string[], call: () => Promise<readonly string[]>): ValueCase {
  return {
    dims: form === undefined ? { field } : { field, form },
    detail: `${field} | ${what}`,
    ...(form === undefined ? { control: true } : {}),
    expected,
    run: () => outcomeOf(call, LIMIT_MS),
  };
}

/** The `.proto` source of a field with the number `literal`. */
const fieldNumberSource = (literal: string): string => `syntax = "proto3"; message M { int32 a = ${literal}; }`;

/** The `.proto` source of a field with the default `literal`. */
const defaultSource = (literal: string): string => `syntax = "proto2"; message M { optional int32 a = 1 [default = ${literal}]; }`;

/** This function parses `source` with `protobufjs`, and gives the number and the default of the field `a` of `M`. */
function protoField(source: string): Promise<readonly string[]> {
  try {
    const field = protobuf.parse(source).root.lookupType("M").fields["a"];
    const fallback = field?.options?.["default"] as unknown;
    return Promise.resolve([`field number ${String(field?.id)}`, ...(fallback === undefined ? [] : [`default ${String(fallback)}`])]);
  } catch (error) {
    return Promise.resolve([errorLine(error)]);
  }
}

/**
 * The target `protobufjs/hex-literal`. The protobuf language specification and `protoc` accept the prefixes `0x` and `0X`
 * of a hex number. The cases with `0x` are the controls.
 */
export const protobufHexTarget: ValueTarget = {
  id: "protobufjs/hex-literal",
  package: "protobufjs",
  version: "8.8.1",
  cases: [
    formCase("number literal", undefined, "field number 0x1F", ["field number 31"], () => protoField(fieldNumberSource("0x1F"))),
    formCase("number literal", "0X1F", "field number 0X1F", ["field number 31"], () => protoField(fieldNumberSource("0X1F"))),
    formCase("number literal", undefined, "default 0x1F", ["field number 1", "default 31"], () => protoField(defaultSource("0x1F"))),
    formCase("number literal", "0X1F", "default 0X1F", ["field number 1", "default 31"], () => protoField(defaultSource("0X1F"))),
  ],
};

/** The URL of each GraphQL client. The `fetch` in memory answers each request, so no request leaves the process. */
const URL = "http://peer.invalid/graphql";

/**
 * This function starts one query of a `createClient` client of `graphql-http`. A `fetch` in memory answers with the data
 * `{ a: 1 }` in the media type `contentType`. The function gives the data that the client read, or its error.
 */
async function httpData(contentType: string): Promise<readonly string[]> {
  const fetchFn: typeof fetch = () =>
    Promise.resolve(new Response(JSON.stringify({ data: { a: 1 } }), { status: 200, headers: { "Content-Type": contentType } }));
  const client = createClient({ url: URL, fetchFn });
  try {
    const data = await new Promise<unknown>((resolve, reject) => {
      let last: unknown;
      client.subscribe({ query: "{ a }" }, { next: (one) => (last = one.data), error: reject, complete: () => resolve(last) });
    });
    return [`data ${JSON.stringify(data)}`];
  } catch (error) {
    return [errorLine(error)];
  }
}

/**
 * The target `graphql-http/content-type`. RFC 9110 makes the type and the subtype of a media type case-insensitive. The
 * case with the media type in lower case is the control.
 */
export const graphqlHttpContentTypeTarget: ValueTarget = {
  id: "graphql-http/content-type",
  package: "graphql-http",
  version: "1.23.1",
  cases: [
    formCase("content-type", undefined, "application/graphql-response+json", ['data {"a":1}'], () => httpData("application/graphql-response+json")),
    formCase("content-type", "Application/GraphQL-Response+JSON", "Application/GraphQL-Response+JSON", ['data {"a":1}'], () => httpData("Application/GraphQL-Response+JSON")),
  ],
};

/** The targets of C039, in the order of the report. */
export const valueFormTargets: readonly ValueTarget[] = [protobufHexTarget, graphqlHttpContentTypeTarget];
