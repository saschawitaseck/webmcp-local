#!/usr/bin/env node
import { runCli } from "../dist/esm/cli.js";

const code = runCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});
process.exitCode = code;
