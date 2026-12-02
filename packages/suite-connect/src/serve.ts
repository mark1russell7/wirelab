import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { errorMessage } from "@mark1russell7/text";
import type { ConformanceClient } from "./clients.ts";
import {
  ClientCompatRequestSchema,
  ClientCompatResponseSchema,
  ClientErrorResultSchema,
} from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import { readSizeDelimited, writeSizeDelimited } from "./protocol.ts";

/**
 * This function reads each `ClientCompatRequest` from `input`, makes its call with `client` and writes a
 * `ClientCompatResponse` to `write`. A request that the client cannot make gets an error result with the reason.
 */
export async function serve(
  input: AsyncIterable<Uint8Array>,
  write: (bytes: Uint8Array) => void,
  client: ConformanceClient,
): Promise<void> {
  for await (const bytes of readSizeDelimited(input)) {
    const request = fromBinary(ClientCompatRequestSchema, bytes);
    const response = create(ClientCompatResponseSchema, { testName: request.testName });
    try {
      response.result = { case: "response", value: await client(request) };
    } catch (thrown) {
      response.result = { case: "error", value: create(ClientErrorResultSchema, { message: errorMessage(thrown) }) };
    }
    write(writeSizeDelimited(toBinary(ClientCompatResponseSchema, response)));
  }
}
