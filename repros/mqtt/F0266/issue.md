# [Bug]: publish() sends a topic with a wildcard as the Topic Name of a PUBLISH

**Version:** MQTT.js 5.17.0. The same code is on `main`.

`client.publish("a/+", ...)` and `client.publish("a/#", ...)` send a PUBLISH with that Topic Name, and the callback gets no error. [MQTT-3.3.2-2] tells that the Topic Name in a PUBLISH must not contain wildcard characters. MQTT 3.1.1 has the same rule.

A server can close the connection at such a packet. Then one bad topic of the application, for example a topic from user input, stops each other publish and subscription of the client.

`subscribe()` and `unsubscribe()` examine their topics with `validateTopics()` and give `Invalid topic ...` to the callback. `publish()` examines nothing.

## Output of the repro

```text
subscribe("f0266/a+") callback: error: Invalid topic f0266/a+
publish("f0266/+") callback: no error
topics that the server got: ["f0266/+"]
the connection closed: true
BUG PRESENT: the client sent a PUBLISH with a wildcard in the Topic Name.
```

## Expected behavior

`publish()` gives `Invalid topic f0266/+` to the callback and sends nothing, as `subscribe()` does. The check is `/[+#]/.test(topic)`.
