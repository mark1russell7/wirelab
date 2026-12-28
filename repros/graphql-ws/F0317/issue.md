# An exception in the next() of one sink closes the socket of all subscriptions with 4004

**Version:** graphql-ws 6.4.3. 6.5.0 has the same code.

The `onmessage` handler of the client has one `try` block for the parse of a message and for its delivery to the sink. When the `next()` of an app throws, the client uses the exception as a bad message. It closes the socket with `4004` and the text of the exception as the reason. The `error()` of each other subscription then gets the exception of the app.

Code: [client.ts L920-L924](https://github.com/enisdenjo/graphql-ws/blob/v6.5.0/src/client.ts#L920-L924) and [L768-L774](https://github.com/enisdenjo/graphql-ws/blob/v6.5.0/src/client.ts#L768-L774)

## What the specification says

The name of the close code `4004` is "Bad response", but the response of the server was correct. The code is also in the list of the fatal codes. So the client does not try again. The documentation gives no rule for a sink that throws. The comparison is with the DOM, where an exception of one listener does not end the connection.

## Output of the repro

The script is `repro.ts` in this folder. The first of two listeners throws at the message `a`, and the peer then sends `b`.

```text
closes of the socket: ["4004 the app throws"], end of the second subscription: ["error the app throws"]
second listener: [], reported exceptions: []
BUG PRESENT: the exception of one sink closed the socket of each subscription.
```

## A possible fix

```diff
diff --git a/src/client.ts b/src/client.ts
--- a/src/client.ts
+++ b/src/client.ts
@@ -918,8 +918,15 @@
             if (done) return;
             switch (message.type) {
               case MessageType.Next: {
-                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- payload will fit type
-                sink.next(message.payload as any);
+                try {
+                  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- payload will fit type
+                  sink.next(message.payload as any);
+                } catch (err) {
+                  // the app threw, not the connection: report it, and keep the socket for the other operations
+                  setTimeout(() => {
+                    throw err;
+                  }, 0);
+                }
                 return;
               }
               case MessageType.Error: {
```

With the same change in the installed package, the repro shows no fault. The test suite of the project did not run on this patch.

Notes for the maintainers:

- The calls of `sink.error` and `sink.complete` have the same gap. This patch does not change them.
- A second choice is to end only the operation whose sink throws.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
