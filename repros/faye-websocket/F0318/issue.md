# A message listener that throws kills the connection, but readyState stays OPEN and no close event comes

**Version:** faye-websocket 0.11.4. 0.12.0 has the same code.

`dispatchEvent` starts the listeners with no `try`. So an exception of a listener goes up into the `pipe()` between the TCP socket and the driver. The `pipe()` of Node.js 26 catches the exception and calls `destroy(error)` of the driver stream. That method drops the error and ends the stream. The process gets no `uncaughtException`, no later message comes, and `send()` gives `false`. The app sees `readyState` 1 and no `close` event.

Code: [event_target.js L19-L27](https://github.com/faye/faye-websocket-node/blob/0.12.0/lib/faye/websocket/api/event_target.js#L19-L27)

## What the specification says

The README tells that the client has the WebSocket API. The [DOM standard](https://dom.spec.whatwg.org/#concept-event-listener-inner-invoke) has the rule in "inner invoke". When a listener throws, the browser reports the exception, and it then starts the next listener.

## Output of the repro

The script is `repro.ts` in this folder. The first of two listeners throws at the message `a`, and the peer then sends `b`.

```text
Node.js v26.15.0: readyState 1, close event: false, send() gave false, the server got []
second listener: [], reported exceptions: []
BUG PRESENT: after the exception, the connection is dead with readyState 1.
```

## A possible fix

```diff
diff --git a/lib/faye/websocket/api/event_target.js b/lib/faye/websocket/api/event_target.js
index 51a4ad9..0d589bc 100644
--- a/lib/faye/websocket/api/event_target.js
+++ b/lib/faye/websocket/api/event_target.js
@@ -20,10 +20,20 @@ var EventTarget = {
     event.target = event.currentTarget = this;
     event.eventPhase = Event.AT_TARGET;
 
-    if (this['on' + event.type])
-      this['on' + event.type](event);
+    var self      = this,
+        listeners = (this.rawListeners || this.listeners).call(this, event.type);
 
-    this.emit(event.type, event);
+    if (this['on' + event.type])
+      listeners = [this['on' + event.type]].concat(listeners);
+
+    // As in the DOM, a listener that throws does not stop the other listeners.
+    listeners.forEach(function(listener) {
+      try {
+        listener.call(self, event);
+      } catch (error) {
+        setTimeout(function() { throw error }, 0);
+      }
+    });
   }
 };
 
```

With the same change in the installed package, the repro shows no fault. The test suite of the project did not run on this patch.

Notes for the maintainers:

- `rawListeners` starts with Node.js 9.4. On an older version, the patch uses `listeners`, which gives a listener of `once` with no wrapper.
- `websocket-driver` drops the error in `IO.destroy`. A second repair there can close the connection with a `close` event.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
