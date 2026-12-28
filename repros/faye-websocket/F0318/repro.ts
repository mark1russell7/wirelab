// faye-websocket 0.11.4, the client. The first of two message listeners throws at the message a.
// Then no message comes and send() gives false, but readyState stays 1 and no close event comes.
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";

/** The part of the client that this script uses. */
interface Client {
  readyState: number;
  addEventListener(type: string, listener: (event: { data: string }) => void): void;
  send(text: string): boolean;
}
const { Client } = createRequire(import.meta.url)("faye-websocket") as { Client: new (url: string) => Client };

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// The process stays alive after an uncaught exception, as in a server or a browser with an error reporter.
const reported: string[] = [];
process.on("uncaughtException", (error) => reported.push(error.message));
const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((resolve) => server.once("listening", resolve));
const { port } = server.address() as AddressInfo;
const received: string[] = [];
server.on("connection", (peer) => peer.on("message", (data) => received.push(String(data))));
const send = (text: string): void => server.clients.forEach((peer) => peer.send(text));

const client = new Client(`ws://127.0.0.1:${port}`);
const second: string[] = [];
let closed = false;
client.addEventListener("message", (event) => {
  if (event.data === "a") throw new Error("the app throws");
});
client.addEventListener("message", (event) => second.push(event.data));
client.addEventListener("close", () => { closed = true; });
await new Promise<void>((resolve) => client.addEventListener("open", () => resolve()));

send("a");
await wait(100);
send("b");
const sent = client.send("from the client");
await wait(200);
console.log(`Node.js ${process.version}: readyState ${client.readyState}, close event: ${closed}, send() gave ${sent}, the server got ${JSON.stringify(received)}`);
console.log(`second listener: ${JSON.stringify(second)}, reported exceptions: ${JSON.stringify(reported)}`);
const bug = !(second.join() === "a,b" && reported.join() === "the app throws" && received.length === 1);
console.log(bug ? "BUG PRESENT: after the exception, the connection is dead with readyState 1." : "BUG ABSENT: each listener got each message.");
process.exit(bug ? 1 : 0);
