import { IncrementalState } from "../src/Util/IncrementalState.js";

// Only the cold start tests persist incremental build state
IncrementalState.directory = false;
