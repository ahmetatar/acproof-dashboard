#!/usr/bin/env node
// A stand-in for the GitHub CLI: answers gh pr list from the JSON file in FAKE_GH ({ open, merged, fail }).
import { readFileSync } from 'node:fs';

const answer = JSON.parse(readFileSync(process.env.FAKE_GH, 'utf8'));
if (answer.fail) {
  process.stderr.write(answer.fail);
  process.exit(1);
}
process.stdout.write(JSON.stringify(answer[process.argv[process.argv.indexOf('--state') + 1]] ?? []));
