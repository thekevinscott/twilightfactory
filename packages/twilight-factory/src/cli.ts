#!/usr/bin/env node
import { enableCompileCache } from "node:module";

// Static imports compile before this module runs, so everything else loads through a dynamic import.
enableCompileCache();
await import("./main.js");
