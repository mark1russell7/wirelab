// npm install, then: node repro.ts (Node.js 22.18 or later runs TypeScript directly)
//
// MQTT 5.0 with the default clean: true. The client sends a QoS 1 PUBLISH, and the network connection closes before
// the PUBACK. The client connects again with Clean Start 1. [MQTT-3.1.2-4]: the client and the server must discard
// their session and start a new one. [MQTT-4.4.0-1]: a client sends a PUBLISH again only when it continues a session.
// So the client must not send the old PUBLISH on the second connection.
import net from "node:net";
import type { AddressInfo } from "node:net";
import mqtt from "mqtt";
import mqttPacket from "mqtt-packet";
import type { Packet } from "mqtt-packet";

setTimeout(() => {
  console.log("time limit");
  process.exit(2);
}, 20000).unref();

// A scripted MQTT 5.0 server. It sends no PUBACK, and it closes the first socket after the first PUBLISH.
const lines: string[] = [];
let connections = 0;
let connacks = 0;
let sentAgain = 0;
const server = net.createServer((socket) => {
  connections += 1;
  const connection = connections;
  const parser = mqttPacket.parser({ protocolVersion: 5 });
  parser.on("packet", (packet: Packet) => {
    if (packet.cmd === "connect") {
      connacks += 1;
      lines.push(`connection ${connection}: CONNECT, Clean Start ${packet.clean === true ? 1 : 0}`);
      socket.write(mqttPacket.generate({ cmd: "connack", sessionPresent: false, reasonCode: 0 }, { protocolVersion: 5 }));
    }
    if (packet.cmd === "publish") {
      lines.push(`connection ${connection}: PUBLISH id ${packet.messageId}, DUP ${packet.dup ? 1 : 0}`);
      if (connection === 1) setTimeout(() => socket.destroy(), 100);
      else sentAgain += 1;
    }
  });
  socket.on("data", (data) => parser.parse(data));
  socket.on("error", () => undefined);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as AddressInfo;

const client = mqtt.connect(`mqtt://127.0.0.1:${port}`, { protocolVersion: 5, clientId: "clean-start", reconnectPeriod: 200 });
await new Promise<void>((resolve) => client.once("connect", () => resolve()));
client.publish("clean-start/t", "once", { qos: 1 }, () => undefined);
while (connacks < 2) await new Promise((resolve) => setTimeout(resolve, 50));
await new Promise((resolve) => setTimeout(resolve, 500));

for (const line of lines) console.log(line);
client.end(true);
server.close();
if (sentAgain > 0) {
  console.log("BUG PRESENT: after a CONNECT with Clean Start 1, the client sent the PUBLISH of the old session again.");
  process.exit(1);
}
console.log("OK: after a CONNECT with Clean Start 1, the client discarded the PUBLISH of the old session.");
process.exit(0);
