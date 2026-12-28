// The sweeps of C014 over the clients of the rig. No arm reads this file, so it does not import the probe module of the class.
import { nativeEventTargets } from "../targets/reconnect-sweeps.ts";
import { describeSweep } from "./sweep.test-setup.ts";

describeSweep("C014", "native-event", nativeEventTargets);
