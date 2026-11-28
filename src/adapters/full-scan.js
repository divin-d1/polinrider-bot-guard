#!/usr/bin/env node
// First-run scan of one repository: every branch, every targeted file.
// Run it once when you install the guard (the "Run workflow" button), or any
// time. It never moves or deletes a branch: for each infected branch it opens
// a pull request that removes the malware, then one summary issue.
//
// In the Action: mode "scan", or mode "push" on a workflow_dispatch / schedule event.
import { appendFileSync } from 'node:fs';
import { Detector, isInfected } from '../core/detect.js';
import { GitHub } from '../core/github.js';
import { isMain } from '../core/main.js';
import { isGuardBranch, Repairer, shouldRepair } from '../core/repair.js';
import { reportTarget, sendReport } from '../core/report.js';
import { CommitScanner } from '../core/scan.js';
import { loadSettings } from '../core/settings.js';

/**
 * @param {{ gh: any, owner: string, repo: string, dryRun?: boolean, detector?: Detector }} opts
 * @returns {Promise<{ rows: { branch: string, sha: string, status: 'clean'|'suspicious'|'infected', findings: number, fix: string }[], summary: { title: string, body: string }, reportUrl: string|null }>}
 */
export async function fullScan({ gh, owner, repo, dryRun = false, detector = new Detector() }) {
  const info = await gh.get(`/repos/${owner}/${repo}`);
  const settings = await loadSettings(gh, owner, repo, info.default_branch);
  const scanner = new CommitScanner(gh, detector);
  const repairer = new Repairer(gh, detector, { dryRun });
  const branches = await gh.all(`/repos/${owner}/${repo}/branches`);
  const rows = [];

  for (const b of branches) {
    if (isGuardBranch(b.name)) continue;
    const sha = b.commit.sha;
    const findings = await scanner.scan(owner, repo, sha, { ignorePaths: settings.ignorePaths, full: true });
    const infected = isInfected(findings);
    const real = findings.filter((f) => f.confidence !== 'info');
    let fix = '';
    if (infected && shouldRepair(settings, b.name, info.default_branch)) {
      const r = await repairer.open(owner, repo, b.name, sha, findings, {
        ignorePaths: settings.ignorePaths,
        rulesVersion: detector.rules.version,
      });
      fix = !r
        ? 'nothing could be fixed automatically; clean it by hand'
        : !r.url
          ? `would open a cleaning pull request (${r.changes.length} file(s))`
          : r.prOpened
            ? `cleaning pull request: ${r.url}`
            : `cleaning branch \`${r.branch}\`, open the pull request: ${r.url}`;
      if (r?.manual.length) fix += ` · ${r.manual.length} item(s) to do by hand`;
    } else if (infected && settings.repair === 'pr') {
      fix = 'side branch: delete it, or merge the cleaned default branch into it';
    } else if (infected) {
      fix = 'repair is off; clean it by hand';
    }
    rows.push({ branch: b.name, sha, status: infected ? 'infected' : real.length ? 'suspicious' : 'clean', findings: real.length, fix });
  }

  const bad = rows.filter((r) => r.status !== 'clean');
  const infectedCount = rows.filter((r) => r.status === 'infected').length;
  const title = `PolinRider Guard: full scan of ${owner}/${repo} — ${infectedCount ? `${infectedCount} infected branch(es)` : 'no malware found'}`;
  const body = [
    `Scanned ${rows.length} branch(es) at their current tips. Nothing was moved or deleted.`,
    '',
    bad.length
      ? ['| Branch | Status | Findings | Fix |', '| --- | --- | --- | --- |', ...bad.map((r) => `| \`${r.branch}\` | ${r.status} | ${r.findings} | ${r.fix || 'review the findings'} |`)].join('\n')
      : 'Every branch is clean. From now on the push mode keeps it that way.',
    '',
    infectedCount
      ? [
          '### What to do now',
          '1. Review and merge each cleaning pull request on GitHub. Do not check out or build the infected branches.',
          '2. Find whose machine is infected: look at who pushed the infected commits (branch activity), clean that machine and revoke its GitHub tokens and sessions from a clean device.',
          '3. Rotate secrets that builds of the infected commits could read.',
          '',
        ].join('\n')
      : '',
    `<sub>polinrider-bot-guard · rules ${detector.rules.version}</sub>`,
  ].join('\n');
  const summary = { title, body };
  const target = reportTarget(settings, owner, repo, info.private === true);
  const reportUrl = !dryRun && bad.length ? await sendReport(gh, target, summary).catch(() => null) : null;
  return { rows, summary, reportUrl };
}

if (isMain(import.meta.url)) {
  const token = process.env.INPUT_TOKEN || process.env.GUARD_TOKEN || process.env.GITHUB_TOKEN;
  const [owner, repo] = (process.env.GITHUB_REPOSITORY ?? '').split('/');
  if (!token || !owner || !repo) {
    console.error('full scan needs GITHUB_REPOSITORY and a token.');
    process.exit(2);
  }
  try {
    const dryRun = (process.env.INPUT_DRY_RUN || process.env.GUARD_DRY_RUN) === 'true';
    const { rows, summary, reportUrl } = await fullScan({ gh: new GitHub({ token }), owner, repo, dryRun });
    const infected = rows.filter((r) => r.status === 'infected').length;
    console.log(`polinrider-guard full scan: ${rows.length} branches, ${infected} infected`);
    if (reportUrl) console.log(`Report: ${reportUrl}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${summary.title}\n\n${summary.body}\n`);
    if (infected) process.exitCode = 1;
  } catch (error) {
    console.error(`polinrider-guard full scan failed: ${error.message}`);
    if (error.status === 403)
      console.error('Give the job "contents: write", "pull-requests: write" and "issues: write".');
    process.exit(1);
  }
}
