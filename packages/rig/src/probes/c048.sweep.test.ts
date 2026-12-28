// The sweeps of C048 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { amplifyUrlTargets } from "../targets/amplify-realtime.ts";
import { urlValueTargets } from "../targets/header-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C048", "amplify-url", amplifyUrlTargets);
describeSweep("C048", "url-value", urlValueTargets);
