// ws 8.23.0. The first of two listeners of addEventListener("message") throws at the message a.
// The second listener does not get a, and no later message comes, but the socket stays open.
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// The process stays alive after an uncaught exception, as in a server or a browser with an error reporter.
const reported: string[] = [];
process.on("uncaughtException", (error) => reported.push(error.message));
const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((resolve) => server.once("listening", resolve));
const { port } = server.address() as AddressInfo;
const send = (text: string): void => server.clients.forEach((peer) => peer.send(text));

const client = new WebSocket(`ws://127.0.0.1:${port}`);
const second: string[] = [];
client.addEventListener("message", (event) => {
  if (event.data === "a") throw new Error("the app throws");
});
client.addEventListener("message", (event) => second.push(String(event.data)));
await new Promise((resolve) => client.once("open", resolve));

send("a");
await wait(100);
send("b");
await wait(200);
console.log(`readyState: ${client.readyState}`);
console.log(`second listener: ${JSON.stringify(second)}, reported exceptions: ${JSON.stringify(reported)}`);
const bug = !(second.join() === "a,b" && reported.join() === "the app throws");
console.log(bug ? "BUG PRESENT: the exception of one listener stopped the other listener and each later message." : "BUG ABSENT: each listener got each message.");
process.exit(bug ? 1 : 0);
