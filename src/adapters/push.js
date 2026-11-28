#!/usr/bin/env node
// GitHub Action, push mode. Runs in the protected repository on every push:
//   on: push  →  uses: divin-d1/polinrider-bot-guard@v1  with: mode: push
import { appendFileSync, readFileSync } from 'node:fs';
import { GitHub } from '../core/github.js';
import { handlePush } from '../core/guard.js';

const token = process.env.INPUT_TOKEN || process.env.GUARD_TOKEN || process.env.GITHUB_TOKEN;
const eventPath = process.env.GITHUB_EVENT_PATH;
if (!eventPath || process.env.GITHUB_EVENT_NAME !== 'push') {
  console.error('push mode must run on a "push" event.');
  process.exit(2);
}
const event = JSON.parse(readFileSync(eventPath, 'utf8'));
const dryRun = (process.env.INPUT_DRY_RUN || process.env.GUARD_DRY_RUN) === 'true';

try {
  const result = await handlePush(new GitHub({ token }), event, { dryRun });
  console.log(`polinrider-guard: ${result.action} - ${result.reason}${result.did ? ` ${result.did}` : ''}`);
  if (result.reportUrl) console.log(`Report: ${result.reportUrl}`);
  if (process.env.GITHUB_STEP_SUMMARY && result.report)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${result.report.title}\n\n${result.report.body}\n`);
  if (result.infected) process.exitCode = 1; // red check on the infected commit
} catch (error) {
  console.error(`polinrider-guard failed: ${error.message}`);
  if (error.status === 403)
    console.error('The token cannot change this branch. Give the job "contents: write", or set a GUARD_TOKEN secret (needed when workflow files changed).');
  process.exit(1);
}
