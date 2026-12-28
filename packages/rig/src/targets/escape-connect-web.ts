/**
 * The scenarios of C008 for a stream call of `@connectrpc/connect-web`. The promise client of `@connectrpc/connect` starts
 * the call when the app calls the method. The app gets an async iterable, and the client waits for the response only at the
 * first read. Thus a call that fails before the first read rejects a promise that no code handles. The documented
 * outcome is an error at the read.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createConnectTransport, createGrpcWebTransport } from "@connectrpc/connect-web";
import { concatBytes } from "../cuts.ts";
import { connectEndStream, envelope, grpcWebTrailer, service, stringValue } from "./connect-web.ts";
import { settleWithin, startHttpPeer } from "./escape-peer.ts";
import type { EscapeOutcome, EscapeScenarios } from "./target.ts";

/** The protocols of the transports of `@connectrpc/connect-web`. */
const PROTOCOLS = ["connect", "grpc-web"] as const;
type Protocol = (typeof PROTOCOLS)[number];

/** The replies of the peer: one message and the end of the stream, HTTP 503, or a connection that ends with no response. */
const REPLIES = ["valid", "http-503", "no-response"] as const;
type Reply = (typeof REPLIES)[number];

/** The time in ms between the call and a late first read. The peer answers on the same host in a small part of it. */
const LATE_MS = 300;

/** The part of the client of `test.Svc` that the scenarios use. The descriptor is data, so the type comes from here. */
interface StreamClient {
  stream(request: { value: string }): AsyncIterable<{ value?: unknown }>;
}

/** The body of a valid stream of each protocol: the message `a` and the end marker. */
const VALID_BODY: Readonly<Record<Protocol, Uint8Array>> = {
  connect: concatBytes([envelope(0, stringValue("a")).bytes, connectEndStream({})]),
  "grpc-web": concatBytes([envelope(0, stringValue("a")).bytes, grpcWebTrailer({ "grpc-status": "0" })]),
};

/** The content type of a valid stream of each protocol. */
const CONTENT_TYPE: Readonly<Record<Protocol, string>> = { connect: "application/connect+proto", "grpc-web": "application/grpc-web+proto" };

/** This function answers one request of `protocol` with `reply`, after the end of the request body. */
function answer(protocol: Protocol, reply: Reply, request: IncomingMessage, response: ServerResponse): void {
  request.resume();
  request.on("end", () => {
    if (reply === "no-response") request.socket.destroy();
    else if (reply === "http-503") response.writeHead(503).end();
    else response.writeHead(200, { "content-type": CONTENT_TYPE[protocol] }).end(VALID_BODY[protocol]);
  });
}

/** This function makes a stream call over `protocol`, waits `readAfterMs`, and then reads each message. It gives the first outcome. */
async function streamCall(protocol: Protocol, reply: Reply, readAfterMs: number): Promise<EscapeOutcome> {
  const peer = await startHttpPeer((request, response) => answer(protocol, reply, request, response));
  const baseUrl = `http://${peer.authority}`;
  const transport = protocol === "connect" ? createConnectTransport({ baseUrl, useBinaryFormat: true }) : createGrpcWebTransport({ baseUrl });
  const client = createClient(service, transport) as unknown as StreamClient;
  return settleWithin(3_000, (settle) => {
    const read = async (): Promise<void> => {
      const responses = client.stream({ value: "x" });
      if (readAfterMs > 0) await delay(readAfterMs);
      const values: string[] = [];
      for await (const one of responses) values.push(String(one.value));
      settle(`the read gives ${values.join(",")}`);
    };
    read().catch((error: unknown) => settle(`the read rejects with ${Code[ConnectError.from(error).code]}`));
  });
}

/** The scenarios of the target `connect-web/stream-call`. */
export const scenarios: EscapeScenarios = Object.fromEntries(
  PROTOCOLS.flatMap((protocol) =>
    REPLIES.flatMap((reply) => [
      [`${protocol}-${reply}-read-at-once`, () => streamCall(protocol, reply, 0)],
      [`${protocol}-${reply}-read-late`, () => streamCall(protocol, reply, LATE_MS)],
    ]),
  ),
);
