#!/usr/bin/env node
// Scheduled sweep. Checks the tip of every branch of every repository owned by
// the listed accounts and organisations; resets infected branches.
// It is the safety net for missed push events and for repositories without the
// push Action. It handles malware only: who may push where is enforced on push.
//
// Env: GUARD_TOKEN       token with Contents, Workflows, Issues, Pull requests (read/write); used for the
//                        state repository and for every owner without its own token
//      GUARD_TOKENS      optional, one "owner=token" per line: fine-grained tokens cover one owner each
//      GUARD_OWNERS      comma-separated users/organisations, e.g. "divin-d1,my-org"
//      GUARD_STATE_REPO  private "owner/name" repository for state and reports
//      GUARD_DRY_RUN     "true" to change nothing; the plan is written to dry-run-report.md in the state repository
// Logs print counts only, so the sweep can run in a public repository.
import { Detector, isInfected } from '../core/detect.js';
import { GitHub, refPath } from '../core/github.js';
import { Remediator } from '../core/remediate.js';
import { isGuardBranch, Repairer, shouldRepair, SIDE_BRANCH_ADVICE } from '../core/repair.js';
import { renderReport, sendReport } from '../core/report.js';
import { CommitScanner } from '../core/scan.js';
import { loadSettings } from '../core/settings.js';
import { isMain } from '../core/main.js';

const MAX_CLEAN_BLOBS = 8000;

/**
 * @param {object} o
 * @param {any} o.gh            client for the state repository (and every owner without its own token)
 * @param {(owner: string) => any} [o.ghFor]  client per owner; fine-grained tokens cover one owner each
 */
export async function sweep({ gh, ghFor = () => gh, owners, stateRepo, dryRun = false, selfRepo = null, detector = new Detector() }) {
  const [stateOwner, stateName] = stateRepo.split('/');
  const errors = [];
  const totals = { repos: 0, branches: 0, checked: 0, infected: 0, reset: 0, repaired: 0, deleted: 0, alerts: 0 };

  const stateFile = await gh.get(`/repos/${stateOwner}/${stateName}/contents/state.json`, { allow404: true });
  const state = stateFile
    ? JSON.parse(Buffer.from(stateFile.content, 'base64').toString('utf8'))
    : { branches: {}, cleanBlobs: [], keepalive: null };
  const cleanBlobs = new Set(state.cleanBlobs ?? []);
  const live = new Set();
  const plan = []; // dry run: what a real run would do, per branch
  const summary = []; // real run: branches that were already infected, reported together

  for (const owner of owners) {
    const og = ghFor(owner);
    const scanner = new CommitScanner(og, detector, { cleanBlobs });
    const fix = new Remediator(og, { dryRun });
    const repairer = new Repairer(og, detector, { dryRun });
    let repos;
    try {
      const account = await og.get(`/users/${owner}`);
      repos =
        account.type === 'Organization'
          ? await og.all(`/orgs/${owner}/repos?type=all`)
          : (await og.all('/user/repos?affiliation=owner')).filter((r) => r.owner.login === owner);
    } catch (e) {
      errors.push(`${owner}: ${e.detail ?? e.message}`);
      continue;
    }
    for (const r of repos.filter((x) => !x.archived && !x.disabled)) {
      totals.repos++;
      let settings;
      let branches;
      try {
        settings = await loadSettings(og, owner, r.name, r.default_branch);
        branches = await og.all(`/repos/${owner}/${r.name}/branches`);
      } catch (e) {
        errors.push(`${owner}/${r.name}: ${e.detail ?? e.message}`);
        continue;
      }
      for (const b of branches) {
        totals.branches++;
        const key = `${owner}/${r.name}:${b.name}`;
        live.add(key);
        const st = (state.branches[key] ??= {});
        const sha = b.commit.sha;
        if (st.seen === sha) continue;
        totals.checked++;
        try {
          // Read every file the first time a branch is seen and while it is known
          // to be infected; otherwise only targeted and changed files.
          const full = !st.seen || st.infected === true;
          const findings = await scanner.scan(owner, r.name, sha, {
            since: full ? null : st.seen,
            ignorePaths: settings.ignorePaths,
            full,
          });
          if (!isInfected(findings)) {
            Object.assign(st, { seen: sha, clean: sha, alerted: null, infected: false });
            const medium = [...new Set(findings.filter((f) => f.confidence === 'medium').map((f) => `\`${f.path}\` ${f.rule}`))];
            const note = medium.join(',');
            if (medium.length && st.noted !== note) {
              // Suspicious only: never changed automatically, but always shown.
              const row = `| \`${owner}/${r.name}\` | \`${b.name}\` | ${medium.join('<br>')} | Suspicious only (medium confidence): nothing changed. Review it. |`;
              (dryRun ? plan : summary).push(row);
              if (!dryRun) st.noted = note;
            }
            continue;
          }
          totals.infected++;
          const previouslyClean = st.clean && st.clean !== sha ? st.clean : null;
          Object.assign(st, { seen: sha, infected: true });
          if (st.alerted === sha) continue;
          const isSelf = selfRepo === `${owner}/${r.name}`;
          let did = 'Reported only (report mode). Nothing was changed.';
          let discarded = [];
          let repair = null;
          const guardBranch = isGuardBranch(b.name);
          if (settings.mode === 'reset' && !isSelf && guardBranch && previouslyClean) {
            // A guard branch (cleaning or held commits) that the sweep saw clean
            // was overwritten with malware: put back the guard's own clean commit,
            // so the open pull request is safe again. Never repaired or deleted.
            await fix.reset(owner, r.name, b.name, previouslyClean);
            did = `Guard branch was overwritten with malware; restored to its clean commit \`${previouslyClean}\`. Check the pull request before merging.`;
            Object.assign(st, { seen: previouslyClean, infected: false });
            totals.reset++;
          } else if (settings.mode === 'reset' && !isSelf && !guardBranch) {
            // Go back only to a tip this sweep saw clean. Without one (first run,
            // old infection) open a cleaning pull request so no work is lost.
            if (!previouslyClean && shouldRepair(settings, b.name, r.default_branch))
              repair = await repairer.open(owner, r.name, b.name, sha, findings, {
                ignorePaths: settings.ignorePaths,
                rulesVersion: detector.rules.version,
              });
            if (previouslyClean) {
              const cmp = await og.get(`/repos/${owner}/${r.name}/compare/${previouslyClean}...${sha}`, { allow404: true });
              discarded = (cmp?.commits ?? []).map((c) => `- \`${c.sha}\` ${c.commit.message.split('\n')[0]}`);
              await fix.reset(owner, r.name, b.name, previouslyClean);
              did = `Branch moved back to clean commit \`${previouslyClean}\`.`;
              Object.assign(st, { seen: previouslyClean, infected: false });
              totals.reset++;
            } else if (repair) {
              did = dryRun
                ? `Would open a pull request that removes the malware (${repair.changes.length} file(s)).`
                : repair.prOpened
                  ? `Cleaning pull request: ${repair.url}`
                  : `Cleaning branch ready, open the pull request: ${repair.url}`;
              if (repair.manual.length) did += ` (${repair.manual.length} item(s) to do by hand)`;
              totals.repaired++;
            } else if (b.name !== r.default_branch && settings.repair === 'pr') {
              did = SIDE_BRANCH_ADVICE;
            } else if (b.name !== r.default_branch) {
              await fix.remove(owner, r.name, b.name);
              did = 'No clean commit to go back to, so the branch was deleted. The commits stay reachable by id.';
              st.deleted = true;
              totals.deleted++;
            } else {
              did = 'Malware could not be removed automatically from the default branch. Clean it by hand.';
            }
          } else if (guardBranch) {
            did = 'This guard branch has no clean commit to go back to; it is never repaired or deleted automatically. Close its pull request and check it by hand.';
          } else if (isSelf) {
            did = 'This is the guard repository itself; it is never changed automatically. Fix it by hand.';
          }
          const high = findings.filter((f) => f.confidence === 'high').map((f) => `\`${f.path}\` ${f.rule}`);
          const row = `| \`${owner}/${r.name}\` | \`${b.name}\` | ${[...new Set(high)].join('<br>')} | ${did} |`;
          st.alerted = sha;
          totals.alerts++;
          if (dryRun) {
            plan.push(row);
            continue;
          }
          if (!previouslyClean) {
            summary.push(row); // old infections: one summary issue per run
            continue;
          }
          // A new infection of a branch that was clean: its own report, naming the pusher.
          const pusher = await lastPusher(og, owner, r.name, b.name);
          const report = renderReport({
            owner,
            repo: r.name,
            branch: b.name,
            sha,
            pusher,
            action: did,
            reason: 'Malware found.',
            findings,
            discarded,
            heldBranch: null,
            repair,
            mentionPusher: settings.mentionPusher,
            rulesVersion: detector.rules.version,
          });
          const target = settings.reportRepo ?? stateRepo;
          await sendReport(target === stateRepo ? gh : ghFor(target.split('/')[0]), target, report);
        } catch (e) {
          errors.push(`${key}: ${e.detail ?? e.message}`);
        }
      }
    }
  }

  for (const key of Object.keys(state.branches))
    if (!live.has(key) || state.branches[key].deleted) delete state.branches[key];
  if (selfRepo && !dryRun) await keepalive(gh, selfRepo, state).catch((e) => errors.push(`keepalive: ${e.detail ?? e.message}`));
  state.cleanBlobs = [...cleanBlobs].slice(-MAX_CLEAN_BLOBS);
  state.lastRun = { at: new Date().toISOString(), totals, errors: errors.slice(0, 50), dryRun };
  if (!dryRun && summary.length)
    await sendReport(gh, stateRepo, renderSummary(summary, detector.rules.version)).catch((e) => errors.push(`summary: ${e.detail ?? e.message}`));
  if (dryRun) await writeDryRunReport(gh, stateOwner, stateName, totals, plan, errors).catch((e) => errors.push(`dry-run report: ${e.detail ?? e.message}`));
  if (!dryRun) {
    const content = Buffer.from(JSON.stringify(state)).toString('base64');
    await gh.request('PUT', `/repos/${stateOwner}/${stateName}/contents/state.json`, {
      message: 'polinrider-guard state',
      content,
      ...(stateFile ? { sha: stateFile.sha } : {}),
    });
  }
  return { totals, errors };
}

/**
 * Extra tokens, one per owner: lines (or commas) of "owner=token".
 * Owners without a line use GUARD_TOKEN. @returns {Map<string, string>} lower-cased owner -> token
 */
export function parseTokens(text) {
  const out = new Map();
  for (const part of text.split(/[\n,]/)) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const owner = part.slice(0, i).trim().toLowerCase();
    const token = part.slice(i + 1).trim();
    if (owner && token) out.set(owner, token);
  }
  return out;
}

/** One issue for every branch that was already infected when the sweep found it. */
function renderSummary(rows, rulesVersion) {
  return {
    title: `PolinRider Guard: ${rows.length} branch(es) need attention`,
    body: [
      'These branches were already infected when the sweep first saw them (or changed while infected), so there was no clean commit to go back to.',
      '',
      '| Repository | Branch | Findings | What the guard did |',
      '| --- | --- | --- | --- |',
      ...rows,
      '',
      '### What to do now',
      '1. Review and merge each cleaning pull request on GitHub. Do not check out, install or build the infected branches.',
      '2. Delete the infected side branches you do not need, or merge the cleaned default branch into them.',
      '3. The machines that pushed these commits are infected: clean them and revoke their GitHub tokens and sessions from a clean device, or the malware comes back.',
      '',
      `<sub>polinrider-bot-guard · rules ${rulesVersion}</sub>`,
    ].join('\n'),
  };
}

/** Dry runs change nothing in the scanned repositories; the plan goes to the private state repository. */
async function writeDryRunReport(gh, owner, repo, totals, plan, errors = []) {
  const body = [
    `# Dry run ${new Date().toISOString()}`,
    '',
    `${totals.repos} repositories, ${totals.branches} branches, ${totals.infected} infected. Nothing was changed.`,
    '',
    plan.length
      ? ['| Repository | Branch | Findings | What a real run would do |', '| --- | --- | --- | --- |', ...plan].join('\n')
      : 'No malware found. A real run would change nothing.',
    '',
    errors.length
      ? [`## Errors (${errors.length})`, '', ...errors.slice(0, 50).map((e) => `- \`${e}\``), '', accessHints(errors, `${owner}/${repo}`).join('\n'), ''].join('\n')
      : '',
  ].join('\n');
  const path = `/repos/${owner}/${repo}/contents/dry-run-report.md`;
  const existing = await gh.get(path, { allow404: true });
  await gh.request('PUT', path, {
    message: 'polinrider-guard dry run',
    content: Buffer.from(body).toString('base64'),
    ...(existing?.sha ? { sha: existing.sha } : {}),
  });
}

/**
 * Plain-language causes for API errors. Safe for public logs: it names only
 * the state repository (already in the workflow file) and HTTP statuses.
 */
export function accessHints(errors, stateRepo) {
  const hints = [];
  const state = errors.filter((e) => e.includes(`/repos/${stateRepo}/`) || e.startsWith('dry-run report:'));
  if (state.length)
    hints.push(
      `Cannot write to the state repository ${stateRepo}. Check that it exists, that the token can access it, ` +
        'and, for an organisation, that an owner approved the token (organisation Settings → Personal access tokens → Pending requests).',
    );
  const statuses = [...new Set(errors.map((e) => e.match(/-> (\d{3})/)?.[1]).filter(Boolean))];
  if (statuses.some((s) => s === '403' || s === '404'))
    hints.push(
      `Some requests were refused (HTTP ${statuses.join(', ')}). A new fine-grained token sees only public repositories until an ` +
        'organisation owner approves it; it also needs Contents, Workflows, Issues and Pull requests read/write on all repositories.',
    );
  return hints;
}

/** Best effort: the account that last pushed to the branch, from repository activity. */
async function lastPusher(gh, owner, repo, branch) {
  const rows = await gh
    .get(`/repos/${owner}/${repo}/activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&per_page=1`, { allow404: true })
    .catch(() => null);
  return rows?.[0]?.actor?.login ?? null;
}

/** GitHub turns off scheduled workflows after 60 days without repository activity. */
async function keepalive(gh, selfRepo, state) {
  if (state.keepalive && Date.now() - Date.parse(state.keepalive) < 25 * 86400e3) return;
  const [o, r] = selfRepo.split('/');
  const repo = await gh.get(`/repos/${o}/${r}`);
  const existing = await gh.get(`/repos/${o}/${r}/git/ref/heads/keepalive`, { allow404: true });
  const parentSha = existing?.object.sha ?? (await gh.get(`/repos/${o}/${r}/git/ref/${refPath(repo.default_branch)}`)).object.sha;
  const parent = await gh.get(`/repos/${o}/${r}/git/commits/${parentSha}`);
  const commit = await gh.request('POST', `/repos/${o}/${r}/git/commits`, { message: 'keepalive', tree: parent.tree.sha, parents: [parentSha] });
  if (existing) await gh.request('PATCH', `/repos/${o}/${r}/git/refs/heads/keepalive`, { sha: commit.sha, force: true });
  else await gh.request('POST', `/repos/${o}/${r}/git/refs`, { ref: 'refs/heads/keepalive', sha: commit.sha });
  state.keepalive = new Date().toISOString();
}

if (isMain(import.meta.url)) {
  const owners = (process.env.GUARD_OWNERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const stateRepo = process.env.GUARD_STATE_REPO ?? '';
  const tokens = parseTokens(process.env.GUARD_TOKENS ?? '');
  if (!process.env.GUARD_TOKEN || !owners.length || !/^[\w.-]+\/[\w.-]+$/.test(stateRepo)) {
    console.error('Set GUARD_TOKEN, GUARD_OWNERS and GUARD_STATE_REPO.');
    process.exit(2);
  }
  try {
    const gh = new GitHub({ token: process.env.GUARD_TOKEN });
    const clients = new Map([...tokens].map(([o, t]) => [o, new GitHub({ token: t })]));
    const { totals, errors } = await sweep({
      gh,
      ghFor: (owner) => clients.get(owner.toLowerCase()) ?? gh,
      owners,
      stateRepo,
      dryRun: process.env.GUARD_DRY_RUN === 'true',
      selfRepo: process.env.GITHUB_REPOSITORY ?? null,
    });
    console.log(
      `sweep: ${totals.repos} repos, ${totals.branches} branches, ${totals.checked} new tips, ${totals.infected} infected, ` +
        `${totals.reset} reset, ${totals.repaired} repair PRs, ${totals.deleted} deleted, ${totals.alerts} reports, ${errors.length} errors (details in the state repository)`,
    );
    for (const h of accessHints(errors, stateRepo)) console.log(`::warning::${h}`);
    if (errors.length) process.exitCode = 1;
  } catch (e) {
    console.error(`sweep failed: ${e.status ?? ''} ${e.name}`);
    for (const h of accessHints([`${e.detail ?? ''}`], stateRepo)) console.log(`::warning::${h}`);
    process.exit(1);
  }
}
