// The generated bodies of W12 that break GraphQL over HTTP. The status is 200, and the media type is the type of a GraphQL
// response. The rule: the caller gets an error. The table `known` has each client that does something else, and the test
// fails when that outcome changes.
import { brokenOutcome, cutBytes, generatedRuns, wireCuts, wireText, type Broken, type BrokenOutcome } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { greetQuery, jsonReply, parseJson, runClient, startGraphqlServer } from "./harness.test-kit.ts";
import { clientNames } from "./index.ts";

const result = wireText.map((hello) => JSON.stringify({ data: { hello } }));
const texts = fc.array(wireText, { minLength: 1, maxLength: 2 });
/** The JSON values that are not a map, not a list and not `null`. */
const plain = fc.oneof(wireText, fc.integer(), fc.boolean());

const rules: readonly Broken<string>[] = [
  { breaks: "an empty body", frames: fc.constant("") },
  { breaks: "a body that is not JSON", frames: wireText.filter((text) => text !== "" && !parseJson(text).ok) },
  { breaks: "a result that ends too soon", frames: fc.tuple(result, fc.nat()).map(([text, at]) => text.slice(0, 1 + (at % (text.length - 1)))) },
  { breaks: "the body null", frames: fc.constant("null") },
  { breaks: "a body that is a text, a number or a boolean", frames: plain.map((value) => JSON.stringify(value)) },
  { breaks: "a body that is an empty list", frames: fc.constant("[]") },
  { breaks: "a body that is a list of texts", frames: texts.map((value) => JSON.stringify(value)) },
  { breaks: "a map with no data and no errors", frames: fc.dictionary(wireText.map((key) => `x${key}`), wireText, { maxKeys: 2 }).map((value) => JSON.stringify(value)) },
  { breaks: "data that is not a map", frames: fc.oneof(plain, texts).map((data) => JSON.stringify({ data })) },
  { breaks: "errors that are a text", frames: wireText.filter((errors) => errors !== "").map((errors) => JSON.stringify({ errors })) },
  { breaks: "errors that are a number or true", frames: fc.oneof(fc.integer({ min: 1 }), fc.constant(true)).map((errors) => JSON.stringify({ errors })) },
  { breaks: "errors that are a map", frames: fc.constant(JSON.stringify({ errors: {} })) },
  { breaks: "an empty list of errors with no data", frames: fc.constant(JSON.stringify({ errors: [] })) },
];

/**
 * The outcomes that are not `refused`, by the client and the rule. For `accepted`, the call ends with no error and no data.
 *
 * client bug: no identifier yet. A GraphQL response is a map with `data`, with `errors` that is a list of one error or
 * more, or with the two (section 7.1 of the GraphQL specification), and `data` is a map or `null` (section 7.1.1). The
 * class is C022, and its probe is not proven.
 */
const known: Readonly<Record<string, Readonly<Record<string, BrokenOutcome>>>> = {
  "graphql-http": {
    "the body null": "accepted",
    "a body that is a text, a number or a boolean": "accepted",
    "a body that is an empty list": "accepted",
    "a body that is a list of texts": "accepted",
    "a map with no data and no errors": "accepted",
    "data that is not a map": "delivered",
    "errors that are a text": "accepted",
    "errors that are a number or true": "accepted",
    "errors that are a map": "accepted",
    "an empty list of errors with no data": "accepted",
  },
  "graphql-request": {
    "a body that is an empty list": "delivered",
    "a map with no data and no errors": "accepted",
    "errors that are a map": "accepted",
    "an empty list of errors with no data": "accepted",
  },
  "@urql/core": {
    "data that is not a map": "delivered",
    "an empty list of errors with no data": "accepted",
  },
  "@apollo/client": {
    "a body that is an empty list": "accepted",
    "a body that is a list of texts": "accepted",
    "data that is not a map": "delivered",
    "errors that are a number or true": "accepted",
    "errors that are a map": "accepted",
    "an empty list of errors with no data": "accepted",
  },
};

describe.each(clientNames)("the broken bodies of GraphQL over HTTP, %s", (client) => {
  it.each(rules.map((rule) => [rule.breaks, rule] as const))("%s", async (breaks, rule) => {
    const wanted = known[client]?.[breaks] ?? "refused";
    await fc.assert(
      fc.asyncProperty(rule.frames, wireCuts, async (body, cuts) => {
        const server = await startGraphqlServer([{ ...jsonReply({}), framing: "chunked", body: cutBytes(new TextEncoder().encode(body), cuts) }]);
        try {
          const outcome = await runClient(client, server.url, greetQuery, { mode: "post" });
          expect(server.requests).toHaveLength(1);
          const fault = outcome.failure !== undefined || outcome.errors.length > 0;
          expect(brokenOutcome({ before: 0, got: outcome.data === undefined ? [] : [outcome.data], end: outcome.timedOut ? undefined : fault ? "fault" : "plain" }), JSON.stringify(outcome)).toBe(wanted);
        } finally {
          await server.close();
        }
      }),
      generatedRuns(`suite-graphql-http/broken/${client}/${breaks}`),
    );
  });
});
