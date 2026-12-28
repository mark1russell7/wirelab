// mqtt 5.17.0 over TCP. A message listener throws at the message a. The client then handles no more packets, but
// client.connected stays true. The PINGRESP is lost too, so the client ends the connection with "Keepalive timeout".
import net from "node:net";
import type { AddressInfo } from "node:net";
import mqtt from "mqtt";
import mqttPacket from "mqtt-packet";
import type { Packet } from "mqtt-packet";

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// The process stays alive after an uncaught exception, as in a server or a browser with an error reporter.
const reported: string[] = [];
process.on("uncaughtException", (error) => reported.push(error.message));
let peer: net.Socket | undefined;
const server = net.createServer((socket) => {
  peer = socket;
  const parser = mqttPacket.parser();
  parser.on("packet", (packet: Packet) => {
    if (packet.cmd === "connect") socket.write(mqttPacket.generate({ cmd: "connack", returnCode: 0, sessionPresent: false }));
    if (packet.cmd === "pingreq") socket.write(mqttPacket.generate({ cmd: "pingresp" }));
  });
  socket.on("data", (data) => parser.parse(data as Buffer));
  socket.on("error", () => undefined);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as AddressInfo;
const send = (payload: string): void => void peer?.write(mqttPacket.generate({ cmd: "publish", topic: "t", payload, qos: 0, dup: false, retain: false }));

const client = mqtt.connect(`mqtt://127.0.0.1:${port}`, { reconnectPeriod: 0, keepalive: 1 });
const second: string[] = [];
const errors: string[] = [];
client.on("error", (error) => errors.push(error.message));
client.on("message", (_topic, payload) => {
  if (String(payload) === "a") throw new Error("the app throws");
});
client.on("message", (_topic, payload) => second.push(String(payload)));
await new Promise<void>((resolve) => client.once("connect", () => resolve()));

send("a");
await wait(100);
send("b");
await wait(200);
console.log(`connected after the message b: ${client.connected}`);
await wait(3500);
console.log(`errors of the client: ${JSON.stringify(errors)}`);
// The listeners are listeners of a Node.js EventEmitter, so the second one does not get a. The message b must come.
console.log(`second listener: ${JSON.stringify(second)}, reported exceptions: ${JSON.stringify(reported)}`);
const bug = !(second.includes("b") && errors.length === 0 && reported.join() === "the app throws");
console.log(bug ? "BUG PRESENT: after the exception, the client handled no packet." : "BUG ABSENT: the client got the next message and the PINGRESP.");
process.exit(bug ? 1 : 0);
