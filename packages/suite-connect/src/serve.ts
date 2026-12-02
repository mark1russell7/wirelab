import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { errorMessage } from "@mark1russell7/text";
import type { ConformanceClient } from "./clients.ts";
import {
  ClientCompatRequestSchema,
  ClientCompatResponseSchema,
  ClientErrorResultSchema,
} from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import type { ClientCompatRequest, ClientCompatResponse } from "./gen/connectrpc/conformance/v1/client_compat_pb.js";
import { readSizeDelimited, writeSizeDelimited } from "./protocol.ts";

/**
 * This function reads each `ClientCompatRequest` from `input`, makes its call with `client` and writes a
 * `ClientCompatResponse` to `write`. A request that the client cannot make gets an error result with the reason.
 * The calls go in parallel, and each response goes out when its call ends. Thus a call that hangs stops only its case.
 * A call that passes its time limit (`limit`, default `callLimitMs`) gets an error result.
 */
export async function serve(
  input: AsyncIterable<Uint8Array>,
  write: (bytes: Uint8Array) => void,
  client: ConformanceClient,
  limit: (request: ClientCompatRequest) => number = callLimitMs,
): Promise<void> {
  const calls: Promise<void>[] = [];
  for await (const bytes of readSizeDelimited(input)) {
    const request = fromBinary(ClientCompatRequestSchema, bytes);
    calls.push(answer(request, client, limit(request)).then((response) => write(writeSizeDelimited(toBinary(ClientCompatResponseSchema, response)))));
  }
  await Promise.all(calls);
}

/** The runner waits 20 seconds for each response. Then it records a setup error, and no known failure excuses it. */
const RUNNER_WAIT_MS = 20_000;

/** The time from the deadline of a call to the end of its time limit */
const DEADLINE_MARGIN_MS = 2_000;

/**
 * This function gives the time limit of the call of `request`: its deadline and a margin, and less than the wait of the
 * runner. A client that does not end a call (class C007) thus gets an error result, and its known failure can excuse it.
 */
export function callLimitMs(request: ClientCompatRequest): number {
  const most = RUNNER_WAIT_MS - DEADLINE_MARGIN_MS;
  return request.timeoutMs === undefined ? most : Math.min(most, request.timeoutMs + DEADLINE_MARGIN_MS);
}

/** This function makes the call of `request` in `limitMs` milliseconds and gives its response. It does not throw. */
async function answer(request: ClientCompatRequest, client: ConformanceClient, limitMs: number): Promise<ClientCompatResponse> {
  const response = create(ClientCompatResponseSchema, { testName: request.testName });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The client gave no result in ${String(limitMs)} ms.`)), limitMs);
  });
  try {
    response.result = { case: "response", value: await Promise.race([client(request), late]) };
  } catch (thrown) {
    response.result = { case: "error", value: create(ClientErrorResultSchema, { message: errorMessage(thrown) }) };
  } finally {
    clearTimeout(timer);
  }
  return response;
}
