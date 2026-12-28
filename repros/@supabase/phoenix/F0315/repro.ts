// @supabase/phoenix 0.4.5, the socket client of @supabase/realtime-js.
// The first of two bindings of one event throws at the message a. The second binding does not get a.
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { Socket } from "@supabase/phoenix";

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// The process stays alive after an uncaught exception, as in a server or a browser with an error reporter.
const reported: string[] = [];
process.on("uncaughtException", (error) => reported.push(error.message));
const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((resolve) => server.once("listening", resolve));
const { port } = server.address() as AddressInfo;
server.on("connection", (peer) => {
  peer.on("message", (data) => {
    const [joinRef, ref, topic, event] = JSON.parse(String(data)) as [string, string, string, string];
    if (event === "phx_join") peer.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]));
  });
});
const news = (text: string): void => server.clients.forEach((peer) => peer.send(JSON.stringify([null, null, "room:1", "news", { text }])));

const socket = new Socket(`ws://127.0.0.1:${port}/socket`, { transport: WebSocket });
socket.connect();
const channel = socket.channel("room:1", {});
const second: string[] = [];
const newsText = (message: unknown): string => (message as { text: string }).text;
channel.on("news", (message: unknown) => {
  if (newsText(message) === "a") throw new Error("the app throws");
});
channel.on("news", (message: unknown) => {
  second.push(newsText(message));
});
await new Promise((resolve) => channel.join().receive("ok", resolve));

news("a");
await wait(100);
news("b");
await wait(200);
console.log(`second listener: ${JSON.stringify(second)}, reported exceptions: ${JSON.stringify(reported)}`);
const bug = !(second.join() === "a,b" && reported.join() === "the app throws");
console.log(bug ? "BUG PRESENT: the exception of one binding stopped the binding after it." : "BUG ABSENT: each binding got each message.");
process.exit(bug ? 1 : 0);
