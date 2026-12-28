# [Bug]: MQTT 5: the client sends the old QoS 1 and QoS 2 messages again on a connection with Clean Start 1

**Version:** MQTT.js 5.17.0. The same code is on `main`.

With MQTT 5.0 and the default `clean: true`, a PUBLISH with no PUBACK goes out again after a reconnect. The CONNECT of that connection has Clean Start 1, so the old session has ended. [MQTT-3.1.2-4] tells the client and the server to discard the session. [MQTT-4.4.0-1] permits a resend only when a session is present.

Pull request #2120 closed #1651 for Clean Start 0 with Session Present 0. In `_onConnect()`, `discardOutgoingSession` needs `!this.options.clean`. Thus a client with `clean: true` keeps the sent messages.

## Output of the repro

```text
connection 1: CONNECT, Clean Start 1
connection 1: PUBLISH id 12965, DUP 0
connection 2: CONNECT, Clean Start 1
connection 2: PUBLISH id 12965, DUP 1
BUG PRESENT: after a CONNECT with Clean Start 1, the client sent the PUBLISH of the old session again.
```

## Expected behavior

The client drops each sent message, and its callback gets the same `Session lost` error as in #2120. A message that the client did not send before goes out with DUP 0.

This change has an effect on many applications, because `clean: true` is the default. Some of them possibly rely on the resend. If the resend is intended, a sentence in the documentation of `clean` tells it to them.
