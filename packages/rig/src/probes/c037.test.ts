// The sweep of C037 over the clients of the rig. The reply cases of the class are in `replies.test.ts`.
import { escapeTargets } from "../targets/form-sweeps.ts";
import { jsonEscapeTargets } from "../targets/echo-sweeps.ts";
import { CLASS_ID } from "./c037.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep(CLASS_ID, "json-escape", jsonEscapeTargets);
describeSweep(CLASS_ID, "escape", escapeTargets);
