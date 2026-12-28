// npm install, then: node repro.ts (Node.js 22.18 or later runs TypeScript directly)
//
// A gRPC-Web server writes the names of its trailer frame with upper-case letters. PROTOCOL-WEB.md tells a server to
// write lower-case names, so the server is wrong. But the client looks for "grpc-status" only, does not see
// "Grpc-Status: 5", and gives the caller of a stream a success. No server is necessary: the script replaces fetch.
import { GrpcWebFetchTransport } from "@protobuf-ts/grpcweb-transport";
import { MessageType, ScalarType } from "@protobuf-ts/runtime";
import { RpcError, ServiceType } from "@protobuf-ts/runtime-rpc";

interface StringValue {
  value: string;
}
const StringValueType = new MessageType<StringValue>("google.protobuf.StringValue", [{ no: 1, name: "value", kind: "scalar", T: ScalarType.STRING }]);
const service = new ServiceType("test.Service", [
  { name: "Unary", I: StringValueType, O: StringValueType },
  { name: "Stream", serverStreaming: true, I: StringValueType, O: StringValueType },
]);
const [unary, stream] = service.methods;
if (unary === undefined || stream === undefined) throw new Error("The service has no methods.");

// One frame of gRPC-Web: a flag, the length in 4 bytes and the data. The flag 0x80 is the trailer frame.
function frame(flag: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + data.length);
  out[0] = flag;
  new DataView(out.buffer).setUint32(1, data.length);
  out.set(data, 5);
  return out;
}

const message = frame(0x00, StringValueType.toBinary({ value: "hi" }));
const trailer = (text: string): Uint8Array => frame(0x80, new TextEncoder().encode(text));

let body = new Uint8Array(0);
globalThis.fetch = () => Promise.resolve(new Response(body, { status: 200, headers: { "content-type": "application/grpc-web+proto" } }));
const transport = new GrpcWebFetchTransport({ baseUrl: "http://example.test", format: "binary" });

const codeOf = (error: unknown): string => (error instanceof RpcError ? error.code : String(error));

async function streamCall(trailers: string): Promise<string> {
  body = new Uint8Array(Buffer.concat([message, trailer(trailers)]));
  try {
    const call = transport.serverStreaming(stream!, { value: "x" }, transport.mergeOptions());
    for await (const _ of call.responses);
    return (await call.status).code;
  } catch (error) {
    return codeOf(error);
  }
}

async function unaryCall(trailers: string): Promise<string> {
  body = new Uint8Array(trailer(trailers));
  try {
    const { status } = await transport.unary(unary!, { value: "x" }, transport.mergeOptions());
    return status.code;
  } catch (error) {
    return codeOf(error);
  }
}

const cases: readonly (readonly [string, string])[] = [
  ["server stream, one message, trailer 'grpc-status: 5'", await streamCall("grpc-status: 5\r\n")],
  ["server stream, one message, trailer 'Grpc-Status: 5'", await streamCall("Grpc-Status: 5\r\n")],
  ["unary, no message, trailer 'grpc-status: 5'", await unaryCall("grpc-status: 5\r\n")],
  ["unary, no message, trailer 'Grpc-Status: 5'", await unaryCall("Grpc-Status: 5\r\n")],
];
let wrong = 0;
for (const [label, got] of cases) {
  if (got !== "NOT_FOUND") wrong += 1;
  console.log(`${label.padEnd(54)} got ${got.padEnd(10)} expected NOT_FOUND`);
}
if (wrong > 0) {
  console.log("BUG PRESENT: the client does not read a trailer name with upper-case letters.");
  process.exit(1);
}
console.log("OK: the client reads each trailer name in any letter case.");
