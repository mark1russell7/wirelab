// pusher-js 8.6.0 on Node.js. The first of two callbacks of one event throws at the message a.
// The second callback does not get a.
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import Pusher from "pusher-js";

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// The process stays alive after an uncaught exception, as in a server or a browser with an error reporter.
const reported: string[] = [];
process.on("uncaughtException", (error) => reported.push(error.message));
const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((resolve) => server.once("listening", resolve));
const { port } = server.address() as AddressInfo;
server.on("connection", (peer) => {
  peer.send(JSON.stringify({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.1", activity_timeout: 120 }) }));
  peer.on("message", (data) => {
    const message = JSON.parse(String(data)) as { event: string; data: { channel?: string } };
    if (message.event === "pusher:subscribe") peer.send(JSON.stringify({ event: "pusher_internal:subscription_succeeded", channel: message.data.channel, data: "{}" }));
  });
});
const send = (text: string): void => server.clients.forEach((peer) => peer.send(JSON.stringify({ event: "news", channel: "room", data: JSON.stringify({ text }) })));

const client = new Pusher("key", { cluster: "mt1", wsHost: "127.0.0.1", wsPort: port, forceTLS: false, enabledTransports: ["ws"], enableStats: false });
const channel = client.subscribe("room");
const second: string[] = [];
channel.bind("news", (message: { text: string }) => {
  if (message.text === "a") throw new Error("the app throws");
});
channel.bind("news", (message: { text: string }) => second.push(message.text));
await new Promise<void>((resolve) => channel.bind("pusher:subscription_succeeded", () => resolve()));

send("a");
await wait(100);
send("b");
await wait(200);
console.log(`state of the connection: ${client.connection.state}`);
console.log(`second listener: ${JSON.stringify(second)}, reported exceptions: ${JSON.stringify(reported)}`);
const bug = !(second.join() === "a,b" && reported.join() === "the app throws");
console.log(bug ? "BUG PRESENT: the exception of one callback stopped the callback after it." : "BUG ABSENT: each callback got each message.");
process.exit(bug ? 1 : 0);
