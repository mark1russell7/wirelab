# An exception in one channel binding stops the bindings after it

**Version:** phoenix 1.8.17. 1.8.19 has the same code.

`Channel.trigger` starts each binding of an event in one loop with no `try`. When one binding throws, the loop ends, and each binding after it misses the event. A library that adds its binding after the app thus loses a message.

Code: [channel.js L276-L279](https://github.com/phoenixframework/phoenix/blob/v1.8.19/assets/js/phoenix/channel.js#L276-L279)

## What the specification says

The documentation of the client gives no rule for a binding that throws. The usual model is the DOM. The [DOM standard](https://dom.spec.whatwg.org/#concept-event-listener-inner-invoke) has the rule in "inner invoke". When a listener throws, the browser reports the exception, and it then starts the next listener.

## Output of the repro

The script is `repro.ts` in this folder. The first of two listeners throws at the message `a`, and the peer then sends `b`.

```text
second listener: ["b"], reported exceptions: ["the app throws"]
BUG PRESENT: the exception of one binding stopped the binding after it.
```

## A possible fix

```diff
diff --git a/assets/js/phoenix/channel.js b/assets/js/phoenix/channel.js
index 76bcb33..9d1573d 100644
--- a/assets/js/phoenix/channel.js
+++ b/assets/js/phoenix/channel.js
@@ -275,7 +275,12 @@ export default class Channel {
 
     for(let i = 0; i < eventBindings.length; i++){
       let bind = eventBindings[i]
-      bind.callback(handledPayload, ref, joinRef || this.joinRef())
+      try {
+        bind.callback(handledPayload, ref, joinRef || this.joinRef())
+      } catch (error){
+        // report the exception in a new task, and go on with the other bindings
+        setTimeout(() => { throw error }, 0)
+      }
     }
   }
 
```

With the same change in the installed package, the repro shows no fault. The test suite of the project did not run on this patch.

Notes for the maintainers:

- The callbacks of `Push.receive` and of the socket start in loops with no `try` too. This patch does not change them.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
