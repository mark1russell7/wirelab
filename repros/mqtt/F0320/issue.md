# After an exception in a message listener, the client handles no more packets but stays connected

**Version:** mqtt 5.17.0. 5.18.1 has the same code.

`handlePublish` calls `client.emit('message', …)` with no `try`, inside the function that handles the packets of a read. An exception of a listener skips `handleMessage`, so the callback of the stream never starts. An app with an `uncaughtException` handler stays alive, and `client.connected` stays `true`. But the client handles no later packet. The `PINGRESP` is lost too, so the client ends the connection with "Keepalive timeout" later. With the default `keepalive` of 60 seconds, the app loses its messages until then.

Code: [publish.ts L326-L330](https://github.com/mqttjs/MQTT.js/blob/v5.18.1/src/lib/handlers/publish.ts#L326-L330)

## What the specification says

The `message` event is an event of a Node.js `EventEmitter`. Its rule stops the listeners after the one that throws, and the exception is an uncaught exception. No rule makes the client drop the packets after that message.

## Output of the repro

The script is `repro.ts` in this folder. The first of two listeners throws at the message `a`, and the peer then sends `b`.

```text
connected after the message b: true
errors of the client: ["Keepalive timeout"]
second listener: [], reported exceptions: ["the app throws"]
BUG PRESENT: after the exception, the client handled no packet.
```

## A possible fix

```diff
diff --git a/src/lib/handlers/publish.ts b/src/lib/handlers/publish.ts
--- a/src/lib/handlers/publish.ts
+++ b/src/lib/handlers/publish.ts
@@ -116,6 +116,22 @@
 
   for now i just suppressed the warnings
   */
+// A listener that throws must not stop the packets after this one: report the exception in a new task.
+const emitMessage = (
+	client: MqttClient,
+	topic: string,
+	message: Buffer,
+	packet: IPublishPacket,
+): void => {
+	try {
+		client.emit('message', topic, message, packet)
+	} catch (error) {
+		setTimeout(() => {
+			throw error
+		}, 0)
+	}
+}
+
 const handlePublish: PacketHandler = (
 	client,
 	packet: IPublishPacket,
@@ -309,7 +325,7 @@
 						)
 						return
 					}
-					client.emit('message', topic, message as Buffer, packet)
+					emitMessage(client, topic, message as Buffer, packet)
 					client.handleMessage(packet, (err) => {
 						if (err) {
 							return done && done(err)
@@ -325,7 +341,7 @@
 		}
 		case 0:
 			// emit the message event
-			client.emit('message', topic, message as Buffer, packet)
+			emitMessage(client, topic, message as Buffer, packet)
 			client.handleMessage(packet, done)
 			break
 		default:
```

With the same change for QoS 0 in the installed package, the repro shows no fault. The QoS 1 part did not run. The test suite of the project did not run on this patch.

Notes for the maintainers:

- `handlers/pubrel.ts` line 17 has the same call for QoS 2. This patch does not change it.
- With this patch, a QoS 1 message gets its `PUBACK` when a listener throws. A maintainer can want no `PUBACK` there.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
