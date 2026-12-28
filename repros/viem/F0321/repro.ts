// viem 2.58.0, the transport webSocket(). Two subscriptions use one socket. The onData of the first one throws at the
// message a. The second subscription gets the error of the app in its onError, and the client closes the socket.
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { createClient, webSocket } from "viem";

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// The process stays alive after an uncaught exception, as in a server or a browser with an error reporter.
const reported: string[] = [];
process.on("uncaughtException", (error) => reported.push(error.message));
const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((resolve) => server.once("listening", resolve));
const { port } = server.address() as AddressInfo;
let count = 0;
let closes = 0;
server.on("connection", (peer) => {
  peer.on("message", (data) => {
    const { id } = JSON.parse(String(data)) as { id: number };
    count += 1;
    peer.send(JSON.stringify({ jsonrpc: "2.0", id, result: `0x${count}` }));
  });
  peer.on("close", () => { closes += 1; });
});
const send = (result: string): void => {
  for (const peer of server.clients) for (const subscription of ["0x1", "0x2"]) peer.send(JSON.stringify({ jsonrpc: "2.0", method: "eth_subscription", params: { subscription, result } }));
};

const client = createClient({ transport: webSocket(`ws://127.0.0.1:${port}`) });
const second: string[] = [];
const errors: string[] = [];
await client.transport.subscribe({ params: ["newHeads"], onData: (data: { result?: unknown }) => { if (data.result === "a") throw new Error("the app throws"); }, onError: () => undefined });
await client.transport.subscribe({ params: ["newHeads"], onData: (data: { result?: unknown }) => { second.push(String(data.result)); }, onError: (error: Error) => errors.push(error.message) });

send("a");
await wait(100);
send("b");
await wait(300);
console.log(`closes of the socket: ${closes}, onError of the second subscription: ${JSON.stringify(errors)}`);
console.log(`second listener: ${JSON.stringify(second)}, reported exceptions: ${JSON.stringify(reported)}`);
const bug = !(second.join() === "a,b" && reported.join() === "the app throws" && errors.length === 0 && closes === 0);
console.log(bug ? "BUG PRESENT: the client used the exception of one onData as an error of the socket." : "BUG ABSENT: the second subscription got each message.");
process.exit(bug ? 1 : 0);
