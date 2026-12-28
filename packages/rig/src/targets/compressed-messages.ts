/**
 * The target of C047 for the message encodings of `@grpc/grpc-js`. A server of `node:http2` sends the messages of a stream
 * and then its status, with no gap. The peer data is the same in each case, and only the encoding of the messages is different.
 * A correct client gives each message and then the status, also for compressed messages.
 *
 * The client gives one message at a time, and it decompresses each message in an asynchronous step. An error status does not
 * wait for the messages that the client holds. Thus the client drops them.
 */
import { deflateSync, gzipSync } from "node:zlib";
import { fromBinary } from "@bufbuild/protobuf";
import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import grpc from "@grpc/grpc-js";
import { concatBytes } from "../cuts.ts";
import { outcomeOf } from "../outcome.ts";
import { envelope, stringValue } from "./connect-web.ts";
import { GRPC_JS, grpcCodeName, startGrpcServer } from "./grpc-js.ts";
import type { ValueCase, ValueTarget } from "./target.ts";

/** The time limit of each case, in milliseconds. */
const LIMIT_MS = 5_000;

/** The flag of a compressed message in the prefix of gRPC. */
const COMPRESSED = 1;

/** The encodings of the messages: a value of the header `grpc-encoding`. */
const ENCODERS = { identity: (bytes: Uint8Array) => bytes, gzip: gzipSync, deflate: deflateSync } as const;
type Encoding = keyof typeof ENCODERS;

/** The messages of each case. */
const MESSAGES = ["a", "b", "c"] as const;

/** The dimensions of each case: values of the dimensions `data` and `pair` of C047. */
const DIMS = { data: "messages before the status", pair: "identity vs compressed" } as const;

/** This function gives the lines of a correct client: each message in order, and then the status. */
const linesOf = (status: number): string[] => [...MESSAGES.map((one) => `message ${one}`), `status ${grpcCodeName(status)}`];

/**
 * This function makes a server stream call. The server sends the messages with the encoding `encoding` and the trailers with
 * `status`. The function gives a line for each message that the app gets, and a line for the status.
 */
async function streamLines(encoding: Encoding, status: number): Promise<string[]> {
  const encode = ENCODERS[encoding];
  const flag = encoding === "identity" ? 0 : COMPRESSED;
  const server = await startGrpcServer({
    status: 200,
    headers: { "content-type": "application/grpc+proto", "grpc-encoding": encoding },
    body: concatBytes(MESSAGES.map((one) => envelope(flag, encode(stringValue(one))).bytes)),
    trailers: { "grpc-status": String(status) },
  });
  const client = new grpc.Client(server.target, grpc.credentials.createInsecure());
  try {
    return await new Promise<string[]>((resolve) => {
      const lines: string[] = [];
      const call = client.makeServerStreamRequest(
        "/test.Svc/Stream",
        (value: Buffer) => value,
        (bytes: Buffer) => fromBinary(StringValueSchema, bytes).value,
        Buffer.from(stringValue("x")),
      );
      call.on("data", (value: string) => lines.push(`message ${value}`));
      // The error event has the same status as the status event. The call ends with the status event.
      call.on("error", () => undefined);
      call.on("status", (got: grpc.StatusObject) => resolve([...lines, `status ${grpcCodeName(got.code)}`]));
    });
  } finally {
    client.close();
    await server.close();
  }
}

/** This function makes one case. A bad case has compressed messages and an error status. */
function caseOf(encoding: Encoding, status: number): ValueCase {
  const bad = encoding !== "identity" && status !== grpc.status.OK;
  return {
    dims: DIMS,
    detail: `${DIMS.data} | ${DIMS.pair} | 3 messages with the encoding ${encoding} and the status ${grpcCodeName(status)}`,
    ...(bad ? {} : { control: true }),
    expected: linesOf(status),
    run: () => outcomeOf(() => streamLines(encoding, status), LIMIT_MS),
  };
}

/** The target `grpc-js/message-encodings`. A lost message is the finding F0255. */
export const grpcJsMessageEncodingTarget: ValueTarget = {
  id: "grpc-js/message-encodings",
  ...GRPC_JS,
  cases: (["identity", "gzip", "deflate"] as const).flatMap((encoding) => [grpc.status.OK, grpc.status.ABORTED].map((status) => caseOf(encoding, status))),
};
