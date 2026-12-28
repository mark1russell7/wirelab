// graphql-ws 6.4.3. Two subscriptions use one client. The sink of the first one throws in next() at the message a.
// The client closes the socket with 4004, and the second subscription ends with an error.
import { createClient } from "graphql-ws";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// The process stays alive after an uncaught exception, as in a server or a browser with an error reporter.
const reported: string[] = [];
process.on("uncaughtException", (error) => reported.push(error.message));
const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((resolve) => server.once("listening", resolve));
const { port } = server.address() as AddressInfo;
const operations = new Set<string>();
const closes: string[] = [];
server.on("connection", (peer) => {
  peer.on("message", (data) => {
    const message = JSON.parse(String(data)) as { type: string; id?: string };
    if (message.type === "connection_init") peer.send(JSON.stringify({ type: "connection_ack" }));
    if (message.type === "subscribe" && message.id !== undefined) operations.add(message.id);
  });
  peer.on("close", (code, reason) => closes.push(`${code} ${String(reason)}`));
});
const send = (a: string): void => {
  for (const peer of server.clients) for (const id of operations) peer.send(JSON.stringify({ id, type: "next", payload: { data: { a } } }));
};

const client = createClient({ url: `ws://127.0.0.1:${port}`, webSocketImpl: WebSocket });
const second: string[] = [];
const ends: string[] = [];
const query = "subscription { a }";
client.subscribe({ query }, { next: ({ data }) => { if (data?.["a"] === "a") throw new Error("the app throws"); }, error: () => undefined, complete: () => undefined });
client.subscribe({ query }, { next: ({ data }) => second.push(String(data?.["a"])), error: (error) => ends.push(`error ${error instanceof Error ? error.message : String(error)}`), complete: () => ends.push("complete") });
while (operations.size < 2) await wait(10);

send("a");
await wait(100);
send("b");
await wait(300);
console.log(`closes of the socket: ${JSON.stringify(closes)}, end of the second subscription: ${JSON.stringify(ends)}`);
console.log(`second listener: ${JSON.stringify(second)}, reported exceptions: ${JSON.stringify(reported)}`);
const bug = !(second.join() === "a,b" && reported.join() === "the app throws" && closes.length === 0);
console.log(bug ? "BUG PRESENT: the exception of one sink closed the socket of each subscription." : "BUG ABSENT: the second subscription got each message.");
process.exit(bug ? 1 : 0);
