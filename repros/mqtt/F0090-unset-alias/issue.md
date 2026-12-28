# [Bug]: MQTT 5: a QoS 1 publish with a Topic Alias that is not registered never settles

**Version:** MQTT.js 5.17.0. The same code is on `main`.

With MQTT 5.0, `publish("", "x", { qos: 1, properties: { topicAlias: 1 } })` never settles when the client did not set the alias on this connection. The client sends no packet, the callback does not come, and the promise of `publishAsync()` stays pending.

Pull request #2119 closed #2098 for an alias above the Topic Alias Maximum. There, `_sendPacket()` calls `_failPublish()`. For an alias that is not registered, `_storeAndSend()` finds the error `Unregistered Topic Alias` and gives it to `cb`. For QoS 1 and QoS 2, `publish()` gives `_sendPacket()` no callback, so `cb` is the no-op. The Packet Identifier also stays in `outgoing`.

## Output of the repro

```text
publish() with an empty topic and topicAlias 1, an alias that the client did not set
QoS 0 publish callback: no error
QoS 1 publish callback: no callback after 2 s
PUBLISH packets that the server got: 1
BUG PRESENT: the client refused the QoS 1 publish, but its callback never came.
```

## Expected behavior

The callback gets the error `Unregistered Topic Alias`, as `_failPublish()` gives the error of #2119. At QoS 0, the client sends the PUBLISH with an empty topic and the unknown alias. The same check before the send refuses it too.
