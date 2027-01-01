# client.timeout(): the time limit does not end a call while the send function is pending

**Version:** json-rpc-2.0 1.8.1.

`client.timeout(ms).request(...)` gives the promise `send(request).then(() => reply)`. At the time limit, the timer puts the error "Request timeout" into the reply. The caller sees that error only after the promise of `send` settles.

The HTTP client of the README returns the promise of `fetch` from `send`. So a server that accepts the request and does not answer keeps the call open. The time limit has no effect there.

Code: [client.ts L195-L212](https://github.com/shogowada/json-rpc-2.0/blob/365d7ce542272f133d6dab7a09caa2df749c0fcb/src/client.ts#L195-L212)

## What the documentation says

The README has this comment for `timeout`: "Automatically fails if it didn't get a response within 10 sec".

## The repro

The script is `repro.ts` in this folder. Its server reads each request and gives no answer. The script sets a limit of 100 ms and waits 1000 ms for two calls:

- A call with the `fetch` client of the README. The fault is present when this call has no end.
- A control with a `send` function that settles at once, as the `send` function of a WebSocket does.

Before you send this report, start the script and put its output here. No CI run of this script is on record.

## A possible fix

```diff
diff --git a/src/client.ts b/src/client.ts
--- a/src/client.ts
+++ b/src/client.ts
@@ -192,7 +192,7 @@ export class JSONRPCClient<ClientParams = void>
         }
       });
 
-    return this.send(
+    const sent = this.send(
       areRequestsOriginallyArray ? requests : requests[0],
       clientParams
     ).then(
@@ -210,6 +210,9 @@ export class JSONRPCClient<ClientParams = void>
         return promise;
       }
     );
+
+    // The reply or the time limit ends a request, also while send is pending.
+    return requestsWithID.length > 0 ? promise : sent;
   }
 
   notify(
```

No test ran on this patch.

Notes for the maintainers:

- With the patch, a failure of `send` still goes to the caller as an error reply.
- A request with no id has no reply, so its promise still waits for `send`.
- The patch does not stop the `fetch` call. Its connection stays open until the app or the server closes it.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
