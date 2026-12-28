// The sweeps of C045 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyRetryTargets } from "../targets/amplify-realtime.ts";
import { retryStopTargets } from "../targets/life-sweeps.ts";
import { retryWaitTargets } from "../targets/retry-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C045", "retry-stop", retryStopTargets);
describeSweep("C045", "amplify-retry", amplifyRetryTargets);
describeSweep("C045", "retry-wait", retryWaitTargets);
