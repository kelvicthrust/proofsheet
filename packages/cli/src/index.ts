#!/usr/bin/env node
import { text } from 'node:stream/consumers';
import { main } from './main.ts';

// Everything the service and its host create stays private to the owner.
process.umask(0o077);

const code = await main(process.argv.slice(2), {
  env: process.env,
  cwd: process.cwd(),
  stdout: (value) => process.stdout.write(value),
  stderr: (value) => process.stderr.write(value),
  stdin: () => text(process.stdin),
});
process.exitCode = code;
// Do not let a stray handle keep a finished command or stopped service alive.
setTimeout(() => process.exit(code), 2_000).unref();
