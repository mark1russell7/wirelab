// The generated results and variables of W12 for GraphQL over HTTP. The server cuts the bytes of each reply at generated
// places, also inside a character. Each client gives the data and the errors of the reply with no change, and the
// server gets the variables of the caller with no change.
import { cutBytes, generatedRuns, wireCuts, wireText } from "@wirelab/suite-engineio/generated";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { greetQuery, jsonReply, parseJson, queryOf, runClient, startGraphqlServer, type Mode } from "./harness.test-kit.ts";
import { clientNames, type ClientName } from "./index.ts";

/** The modes of each client. The reference client of `graphql-http` has only POST. */
const cases = clientNames.flatMap((client): (readonly [ClientName, Mode])[] => (client === "graphql-http" ? [[client, "post"]] : [[client, "post"], [client, "get"]]));

const result = fc.record({ hello: fc.option(wireText), errors: fc.array(wireText, { maxLength: 3 }) });

describe("the generated results and variables of GraphQL over HTTP", () => {
  it.each(cases)("%s, %s: the caller and the server get each value with no change", async (client, mode) => {
    await fc.assert(
      fc.asyncProperty(wireText, result, wireCuts, async (name, { hello, errors }, cuts) => {
        const body = { data: { hello }, ...(errors.length === 0 ? {} : { errors: errors.map((message) => ({ message })) }) };
        const reply = jsonReply(body);
        const server = await startGraphqlServer([{ ...reply, framing: "chunked", body: cutBytes(new TextEncoder().encode(JSON.stringify(body)), cuts) }]);
        try {
          const outcome = await runClient(client, server.url, { ...greetQuery, variables: { name } }, { mode });
          expect(outcome).toEqual({ data: { hello }, errors, failure: undefined, timedOut: false });
          expect(server.requests).toHaveLength(1);
          const request = server.requests[0];
          const sent = mode === "get" ? parseJson(queryOf(request?.target ?? "").get("variables") ?? "") : parseJson(request?.body ?? "");
          expect(sent.ok && (mode === "get" ? sent.value : (sent.value as { variables: unknown }).variables)).toEqual({ name });
        } finally {
          await server.close();
        }
      }),
      generatedRuns(`suite-graphql-http/${client}/${mode}`),
    );
  });
});
