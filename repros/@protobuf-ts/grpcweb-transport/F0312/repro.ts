// npm install, then: node repro.ts (Node.js 22.18 or later runs TypeScript directly)
//
// A gRPC-Web server writes its content type with upper-case letters. RFC 9110 makes a media type case-insensitive, so
// the reply is valid. But the client refuses it. No server is necessary: the script replaces fetch.
import { GrpcWebFetchTransport } from "@protobuf-ts/grpcweb-transport";
import { MessageType, ScalarType } from "@protobuf-ts/runtime";
import { RpcError, ServiceType } from "@protobuf-ts/runtime-rpc";

interface StringValue {
  value: string;
}
const StringValueType = new MessageType<StringValue>("google.protobuf.StringValue", [{ no: 1, name: "value", kind: "scalar", T: ScalarType.STRING }]);
const service = new ServiceType("test.Service", [{ name: "Unary", I: StringValueType, O: StringValueType }]);
const [unary] = service.methods;
if (unary === undefined) throw new Error("The service has no method.");

// One frame of gRPC-Web: a flag, the length in 4 bytes and the data. The flag 0x80 is the trailer frame.
function frame(flag: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + data.length);
  out[0] = flag;
  new DataView(out.buffer).setUint32(1, data.length);
  out.set(data, 5);
  return out;
}

const body = Buffer.concat([frame(0x00, StringValueType.toBinary({ value: "hi" })), frame(0x80, new TextEncoder().encode("grpc-status: 0\r\n"))]);

async function call(contentType: string): Promise<string> {
  globalThis.fetch = () => Promise.resolve(new Response(body, { status: 200, headers: { "content-type": contentType } }));
  const transport = new GrpcWebFetchTransport({ baseUrl: "http://example.test", format: "binary" });
  try {
    const { response } = await transport.unary(unary!, { value: "x" }, transport.mergeOptions());
    return (response as StringValue).value;
  } catch (error) {
    return error instanceof RpcError ? `${error.code}: ${error.message}` : String(error);
  }
}

let wrong = 0;
for (const type of ["application/grpc-web+proto", "Application/Grpc-Web+Proto", "application/grpc-web", "Application/gRPC-Web"]) {
  const got = await call(type);
  if (got !== "hi") wrong += 1;
  console.log(`${type.padEnd(28)} got ${got}`);
}
if (wrong > 0) {
  console.log("BUG PRESENT: the client refuses a content type with upper-case letters.");
  process.exit(1);
}
console.log("OK: the client reads the content type in any letter case.");
