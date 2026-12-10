#!/usr/bin/env node
// @ts-check

import { createCli } from "./index.js";

const program = createCli();
await program.parseAsync(process.argv);
