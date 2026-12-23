// npm install, then: node repro.ts (Node.js 22.18 or later runs TypeScript directly)
//
// The application publishes to a topic with a wildcard. [MQTT-3.3.2-2]: the Topic Name of a PUBLISH must not contain
// wildcard characters. The client sends the PUBLISH. The server of this script closes the connection, as a server does
// for a malformed packet, so a valid message on the same connection is lost too.
import net from "node:net";
import type { AddressInfo } from "node:net";
import mqtt from "mqtt";
import mqttPacket from "mqtt-packet";
import type { Packet } from "mqtt-packet";

setTimeout(() => {
  console.log("time limit");
  process.exit(2);
}, 20000).unref();

// A scripted MQTT 5.0 server: it records the topic of each PUBLISH, and it closes the connection at a wildcard.
const topics: string[] = [];
const server = net.createServer((socket) => {
  const parser = mqttPacket.parser({ protocolVersion: 5 });
  parser.on("packet", (packet: Packet) => {
    if (packet.cmd === "connect") {
      socket.write(mqttPacket.generate({ cmd: "connack", sessionPresent: false, reasonCode: 0 }, { protocolVersion: 5 }));
    }
    if (packet.cmd !== "publish" || socket.writableEnded) return;
    topics.push(packet.topic);
    // The reason code 144 is "Topic Name invalid".
    if (/[+#]/.test(packet.topic)) socket.end(mqttPacket.generate({ cmd: "disconnect", reasonCode: 144 }, { protocolVersion: 5 }));
  });
  socket.on("data", (data) => parser.parse(data));
  socket.on("error", () => undefined);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as AddressInfo;

const client = mqtt.connect(`mqtt://127.0.0.1:${port}`, { protocolVersion: 5, reconnectPeriod: 0 });
client.on("error", () => undefined);
await new Promise<void>((resolve) => client.once("connect", () => resolve()));
let closed = false;
client.once("close", () => {
  closed = true;
});
const outcomeOf = (call: (done: (error?: Error | null) => void) => void): Promise<string> =>
  new Promise((resolve) => call((error) => resolve(error ? `error: ${error.message}` : "no error")));
console.log(`subscribe("f0266/a+") callback: ${await outcomeOf((done) => client.subscribe("f0266/a+", (error) => done(error)))}`);
console.log(`publish("f0266/+") callback: ${await outcomeOf((done) => client.publish("f0266/+", "x", { qos: 0 }, (error) => done(error)))}`);
await new Promise((resolve) => setTimeout(resolve, 300));

console.log(`topics that the server got: ${JSON.stringify(topics)}`);
console.log(`the connection closed: ${closed}`);
client.end(true);
server.close();
if (topics.some((topic) => /[+#]/.test(topic))) {
  console.log("BUG PRESENT: the client sent a PUBLISH with a wildcard in the Topic Name.");
  process.exit(1);
}
console.log("OK: the client sent no PUBLISH with a wildcard in the Topic Name.");
process.exit(0);
