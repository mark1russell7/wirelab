// The sweep of C033 over the clients of the rig. The reply cases of the class are in `replies.test.ts`.
import { failedReplyTargets } from "../targets/http-sweeps.ts";
import { emptyFailureTargets } from "../targets/status-sweeps.ts";
import { CLASS_ID } from "./c033.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep(CLASS_ID, "failed-replies", failedReplyTargets);
describeSweep(CLASS_ID, "empty-failure", emptyFailureTargets);
