// json-rpc-2.0 1.8.1. client.timeout(ms) gives a client whose calls fail after ms. The caller gets the promise
// send(request).then(() => reply), so the time limit has no effect until the send function of the app settles. The HTTP
// client of the README returns the promise of fetch from send. A server that accepts the request and does not answer thus
// keeps the call open with no end.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { JSONRPCClient, type JSONRPCResponse } from "json-rpc-2.0";

const LIMIT_MS = 100;
const WAIT_MS = 1_000;

/** This function gives the end of `call`, or "no end" when the call has no end after `WAIT_MS`. */
async function endOf(call: PromiseLike<unknown>): Promise<string> {
  const start = performance.now();
  const end = await Promise.race([
    Promise.resolve(call).then(
      (value) => `value ${JSON.stringify(value)}`,
      (error: unknown) => `error "${error instanceof Error ? error.message : String(error)}"`,
    ),
    new Promise<string>((resolve) => setTimeout(resolve, WAIT_MS, "no end")),
  ]);
  return `${end} after ${String(Math.round(performance.now() - start))} ms`;
}

// This server reads each request and gives no answer.
const server = createServer((request) => void request.resume());
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;

// The send function of the README: it returns the promise of fetch.
const client: JSONRPCClient = new JSONRPCClient(async (request) => {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
  if (response.status === 200) client.receive((await response.json()) as JSONRPCResponse);
  else if (request.id !== undefined) throw new Error(response.statusText);
});
// The control: a send function that settles at once, as the send function of a WebSocket does.
const control = new JSONRPCClient(() => Promise.resolve());

const http = await endOf(client.timeout(LIMIT_MS).request("echo", { text: "a" }));
const socket = await endOf(control.timeout(LIMIT_MS).request("echo", { text: "a" }));
console.log(`timeout(${String(LIMIT_MS)}) with a send that settles at once: ${socket}`);
console.log(`timeout(${String(LIMIT_MS)}) with the fetch client of the README: ${http}`);
console.log("expected: each call fails with the error of the time limit");

const bug = http.startsWith("no end");
console.log(bug ? "BUG PRESENT" : "BUG ABSENT");
server.closeAllConnections();
server.close();
process.exit(bug ? 1 : 0);
