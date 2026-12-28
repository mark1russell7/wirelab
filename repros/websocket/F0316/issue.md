# W3CWebSocket: an exception in one message listener stops the listeners after it

**Version:** websocket 1.0.35. 1.0.35 is the newest release.

`W3CWebSocket` gets its `dispatchEvent` from the package `yaeti` 0.0.6. That function starts the `on*` handler and each listener with no `try`. When one of them throws, the listeners after it miss the event.

Code: [EventTarget.js L107-L116 of yaeti](https://github.com/ibc/yaeti/blob/0.0.6/lib/EventTarget.js#L107-L116)

## What the specification says

The README tells that `W3CWebSocket` has the W3C WebSocket API. The [DOM standard](https://dom.spec.whatwg.org/#concept-event-listener-inner-invoke) has the rule in "inner invoke". When a listener throws, the browser reports the exception, and it then starts the next listener.

## Output of the repro

The script is `repro.ts` in this folder. The first of two listeners throws at the message `a`, and the peer then sends `b`.

```text
second listener: ["b"], reported exceptions: ["the app throws"]
BUG PRESENT: the exception of one listener stopped the listener after it.
```

## A possible fix

```diff
diff --git a/lib/EventTarget.js b/lib/EventTarget.js
index 403c75b..b862851 100644
--- a/lib/EventTarget.js
+++ b/lib/EventTarget.js
@@ -73,6 +73,17 @@ function _removeEventListener(type, oldListener) {
 	}
 }
 
+// As in the DOM, a listener that throws does not stop the other listeners.
+function invoke(target, listener, event) {
+	try {
+		listener.call(target, event);
+	} catch (error) {
+		setTimeout(function () {
+			throw error;
+		}, 0);
+	}
+}
+
 function _dispatchEvent(event) {
 	var
 		type,
@@ -104,7 +115,7 @@ function _dispatchEvent(event) {
 
 	dummyListener = this['on' + type];
 	if (typeof dummyListener === 'function') {
-		dummyListener.call(this, event);
+		invoke(this, dummyListener, event);
 	}
 
 	for (i = 0; !!(listener = listenersType[i]); i++) {
@@ -112,7 +123,7 @@ function _dispatchEvent(event) {
 			break;
 		}
 
-		listener.call(this, event);
+		invoke(this, listener, event);
 	}
 
 	return !event.defaultPrevented;
```

With the same change in the installed package, the repro shows no fault. The test suite of the project did not run on this patch.

Notes for the maintainers:

- The patch is for `yaeti`, which is a package of another author.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
