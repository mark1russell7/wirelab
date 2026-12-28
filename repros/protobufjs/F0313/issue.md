# verify() accepts an integer outside the range of its 32-bit field, and encode() writes a different number

**Version:** protobufjs 8.8.1, the newest release.

The README describes `verify` as: "Checks whether a plain object can be encoded as-is." For `int32`, `uint32`, `sint32`, `fixed32` and `sfixed32`, the generated code examines only `util.isInteger(value)`. So `verify({ int32: 2 ** 31 })` gives `null`. `encode` then writes `-2147483648`, with no error.

Code: [verifier.js L47-L54](https://github.com/protobufjs/protobuf.js/blob/798b4c942cca81a7ae0a2694f28ecd2985d386c9/src/verifier.js#L47-L54)

## What the specification says

The [scalar value types](https://protobuf.dev/programming-guides/proto3/#scalar) map `int32` to a signed integer of 32 bits and `uint32` to an unsigned one. The same page says of the setters: "In all cases, setting values to a field will perform type checking to make sure it is valid." A number such as 2^31 is not a valid `int32`.

This report is about `verify` only. The README tells that `encode` does not verify its input, and that is a clear choice.

## Output of the repro

The script is `repro.ts` in this folder.

```text
int32     2147483647  verify: null, decoded: 2147483647
int32     2147483648  verify: null, decoded: -2147483648
uint32    4294967295  verify: null, decoded: 4294967295
uint32    4294967297  verify: null, decoded: 1
uint32            -1  verify: null, decoded: 4294967295
sint32    2147483648  verify: null, decoded: -2147483648
fixed32   4294967296  verify: null, decoded: 0
sfixed32  2147483648  verify: null, decoded: -2147483648
BUG PRESENT: verify accepted 6 values that encode changes.
```

## A possible fix

```diff
diff --git a/src/verifier.js b/src/verifier.js
index 2e9f0a7..9a09da4 100644
--- a/src/verifier.js
+++ b/src/verifier.js
@@ -45,11 +45,14 @@ function genVerifyValue(gen, field, fieldIndex, ref) {
     } else {
         switch (field.type) {
             case "int32":
-            case "uint32":
             case "sint32":
-            case "fixed32":
             case "sfixed32": gen
-                ("if(!util.isInteger(%s))", ref)
+                ("if(!util.isInteger(%s)||%s<-2147483648||%s>2147483647)", ref, ref, ref)
+                    ("return%j", invalid(field, "integer"));
+                break;
+            case "uint32":
+            case "fixed32": gen
+                ("if(!util.isInteger(%s)||%s<0||%s>4294967295)", ref, ref, ref)
                     ("return%j", invalid(field, "integer"));
                 break;
             case "int64":
```

Two points for the maintainers:

- An app that gives `-1` for a `uint32` gets a problem from `verify` after this change. Today, `encode` writes 4294967295 for it.
- The same gap exists for the keys of a map and for the 64-bit types. This patch does not change them.

The test suite of protobuf.js did not run on this patch.

An AI coding assistant (Claude Code) found this fault, wrote the repro and wrote this text.
