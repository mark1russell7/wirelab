// websocket 1.0.35, the class w3cwebsocket.
// The first of two message listeners throws at the message a. The second listener does not get a.
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";

/** The part of the WebSocket API that this script uses. */
interface Client {
  addEventListener(type: string, listener: (event: { data: string }) => void): void;
}
const { w3cwebsocket: W3CWebSocket } = createRequire(import.meta.url)("websocket") as { w3cwebsocket: new (url: string) => Client };

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// The process stays alive after an uncaught exception, as in a server or a browser with an error reporter.
const reported: string[] = [];
process.on("uncaughtException", (error) => reported.push(error.message));
const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((resolve) => server.once("listening", resolve));
const { port } = server.address() as AddressInfo;
const send = (text: string): void => server.clients.forEach((peer) => peer.send(text));

const client = new W3CWebSocket(`ws://127.0.0.1:${port}`);
const second: string[] = [];
client.addEventListener("message", (event) => {
  if (event.data === "a") throw new Error("the app throws");
});
client.addEventListener("message", (event) => second.push(event.data));
await new Promise<void>((resolve) => client.addEventListener("open", () => resolve()));

send("a");
await wait(100);
send("b");
await wait(200);
console.log(`second listener: ${JSON.stringify(second)}, reported exceptions: ${JSON.stringify(reported)}`);
const bug = !(second.join() === "a,b" && reported.join() === "the app throws");
console.log(bug ? "BUG PRESENT: the exception of one listener stopped the listener after it." : "BUG ABSENT: each listener got each message.");
process.exit(bug ? 1 : 0);
