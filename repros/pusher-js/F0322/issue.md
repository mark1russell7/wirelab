# An exception in one callback stops the callbacks after it, and on Node.js the messages stop

**Version:** pusher-js 8.6.0. 8.6.0 is the newest release.

`Dispatcher.emit` starts the callbacks of an event in one loop with no `try`. When one callback throws, the callbacks after it miss the event. The Node.js build contains `faye-websocket`. There, the exception goes up into the stream of the socket and ends it. So no later message comes, the process gets no `uncaughtException`, and `connection.state` stays `connected`.

Code: [dispatcher.ts L74-L77](https://github.com/pusher/pusher-js/blob/v8.6.0/src/core/events/dispatcher.ts#L74-L77)

## What the specification says

The documentation gives no rule for a callback that throws. The usual model is the DOM. The [DOM standard](https://dom.spec.whatwg.org/#concept-event-listener-inner-invoke) has the rule in "inner invoke". When a listener throws, the browser reports the exception, and it then starts the next listener.

## Output of the repro

The script is `repro.ts` in this folder. The first of two listeners throws at the message `a`, and the peer then sends `b`.

```text
state of the connection: connected
second listener: [], reported exceptions: []
BUG PRESENT: the exception of one callback stopped the callback after it.
```

## A possible fix

```diff
diff --git a/src/core/events/dispatcher.ts b/src/core/events/dispatcher.ts
index 474f7ca..1ba0a36 100644
--- a/src/core/events/dispatcher.ts
+++ b/src/core/events/dispatcher.ts
@@ -73,7 +73,14 @@ export default class Dispatcher {
 
     if (callbacks && callbacks.length > 0) {
       for (var i = 0; i < callbacks.length; i++) {
-        callbacks[i].fn.apply(callbacks[i].context || global, args);
+        try {
+          callbacks[i].fn.apply(callbacks[i].context || global, args);
+        } catch (error) {
+          // report the exception in a new task, and go on with the other callbacks
+          setTimeout(() => {
+            throw error;
+          }, 0);
+        }
       }
     } else if (this.failThrough) {
       this.failThrough(eventName, data);
```

With the same change in the installed package, the repro shows no fault. The test suite of the project did not run on this patch.

Notes for the maintainers:

- The loop of the global callbacks, in the same function, has the same gap. This patch does not change it.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
