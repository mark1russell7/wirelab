// The sweeps of C024 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { echoedValueTargets } from "../targets/echo-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C024", "echoed-value", echoedValueTargets);
