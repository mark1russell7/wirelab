// Repro: @stomp/stompjs 7.5.0, messages still come after forceDisconnect() or deactivate({ force: true }).
//
// The parser gives each STOMP frame of a WebSocket message to the client in one loop. The close
// replaces the onmessage handler of the socket, but the loop that already operates goes on. So the
// callback of the subscription gets the rest of the same WebSocket message after the close.
import { Client } from "@stomp/stompjs";
import { WebSocket, WebSocketServer } from "ws";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A STOMP server that sends two MESSAGE frames in one WebSocket message.
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((resolve) => wss.on("listening", resolve));
const { port } = wss.address() as { port: number };
const message = (id: string) => `MESSAGE\nsubscription:sub-1\nmessage-id:${id}\ndestination:/queue/a\n\n${id}\0`;
wss.on("connection", (socket) => {
  socket.on("message", (data: Buffer) => {
    const text = data.toString("utf8");
    if (text.startsWith("CONNECT")) socket.send("CONNECTED\nversion:1.2\n\n\0");
    if (text.startsWith("SUBSCRIBE")) socket.send(message("first") + message("second"));
  });
});

async function messagesAfterClose(close: (client: Client) => void): Promise<string[]> {
  const late: string[] = [];
  let closed = false;
  const client = new Client({
    webSocketFactory: () => new WebSocket(`ws://127.0.0.1:${port}`, ["v12.stomp"]),
    reconnectDelay: 0,
    heartbeatIncoming: 0,
    heartbeatOutgoing: 0,
  });
  client.onConnect = () => {
    client.subscribe(
      "/queue/a",
      (frame) => {
        if (closed) late.push(frame.body);
        closed = true;
        close(client);
      },
      { id: "sub-1" },
    );
  };
  client.activate();
  await sleep(300);
  await client.deactivate({ force: true });
  if (!closed) throw new Error("The client got no message.");
  return late;
}

const afterForceDisconnect = await messagesAfterClose((client) => client.forceDisconnect());
const afterDeactivate = await messagesAfterClose((client) => void client.deactivate({ force: true }));
wss.close();
console.log(`messages after forceDisconnect(): ${JSON.stringify(afterForceDisconnect)}`);
console.log(`messages after deactivate({ force: true }): ${JSON.stringify(afterDeactivate)}`);
console.log(afterForceDisconnect.length + afterDeactivate.length > 0 ? "BUG PRESENT" : "BUG ABSENT");
process.exit(0);
