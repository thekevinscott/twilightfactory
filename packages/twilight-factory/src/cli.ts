#!/usr/bin/env node
import { enableCompileCache } from "node:module";

// Static imports compile before this module's body runs, so the rest of tf loads after the cache is on.
enableCompileCache();
await import("./main.js");
