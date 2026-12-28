# addEventListener: a message listener that throws stops the other listeners and each later message

**Version:** ws 8.23.0. 8.23.4 has the same code.

`callListener` starts a listener of `addEventListener` with no `try`. The exception goes up through `emit` into the receiver before the receiver sets its next state. An app with an `uncaughtException` handler stays alive, but the receiver handles no more data. The socket stays at `readyState` 1 with no `close` event.

Code: [event-target.js L286-L292](https://github.com/websockets/ws/blob/8.23.4/lib/event-target.js#L286-L292)

## What the specification says

The documentation tells that `addEventListener` emulates the `EventTarget` interface. The [DOM standard](https://dom.spec.whatwg.org/#concept-event-listener-inner-invoke) has the rule in "inner invoke". When a listener throws, the browser reports the exception, and it then starts the next listener.

## Output of the repro

The script is `repro.ts` in this folder. The first of two listeners throws at the message `a`, and the peer then sends `b`.

```text
readyState: 1
second listener: [], reported exceptions: ["the app throws"]
BUG PRESENT: the exception of one listener stopped the other listener and each later message.
```

## A possible fix

```diff
diff --git a/lib/event-target.js b/lib/event-target.js
index fea4cbc..8aabb41 100644
--- a/lib/event-target.js
+++ b/lib/event-target.js
@@ -284,9 +284,16 @@ module.exports = {
  * @private
  */
 function callListener(listener, thisArg, event) {
-  if (typeof listener === 'object' && listener.handleEvent) {
-    listener.handleEvent.call(listener, event);
-  } else {
-    listener.call(thisArg, event);
+  try {
+    if (typeof listener === 'object' && listener.handleEvent) {
+      listener.handleEvent.call(listener, event);
+    } else {
+      listener.call(thisArg, event);
+    }
+  } catch (error) {
+    // As in the DOM, report the exception and go on with the other listeners.
+    process.nextTick(() => {
+      throw error;
+    });
   }
 }
```

With the same change in the installed package, the repro shows no fault. The test suite of the project did not run on this patch.

Notes for the maintainers:

- The exception is still an uncaught exception. So a process with no handler ends, as it does today.
- `engine.io-client` sets `onmessage` of `ws`. A listener of its app that throws stops the client in the same way. With the native `WebSocket` of Node.js, the next message comes.
- The repro does not examine a listener of `on("message")`. Its rule is the rule of an `EventEmitter`.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
