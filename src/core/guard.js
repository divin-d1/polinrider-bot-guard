// Handles one push event end to end: settings → scan → decide → act → report.
// Used by the GitHub Action (push mode) and, later, by the hosted GitHub App.
import { Detector, isInfected } from './detect.js';
import { ZERO_SHA } from './github.js';
import { decide } from './policy.js';
import { Remediator } from './remediate.js';
import { isGuardBranch, Repairer, shouldRepair, SIDE_BRANCH_ADVICE } from './repair.js';
import { renderReport, reportTarget, sendReport } from './report.js';
import { CommitScanner } from './scan.js';
import { isProtected, loadSettings } from './settings.js';

const DEFAULT_BOTS = ['github-actions[bot]', 'polinrider-bot-guard[bot]'];

/**
 * @param {import('./github.js').GitHub} gh
 * @param {any} event  GitHub push webhook payload
 * @param {{ detector?: Detector, dryRun?: boolean, botLogins?: string[] }} [opts]
 */
export async function handlePush(gh, event, { detector = new Detector(), dryRun = false, botLogins = DEFAULT_BOTS } = {}) {
  const owner = event.repository.owner.login ?? event.repository.owner.name;
  const repo = event.repository.name;
  const isDefault = (b) => b === event.repository.default_branch;
  if (!event.ref?.startsWith('refs/heads/') || event.deleted) return { action: 'none', reason: 'Not a branch update.' };
  const branch = event.ref.slice('refs/heads/'.length);
  const { before, after } = event;
  const pusher = event.sender?.login ?? null;

  const trustedRef = before && before !== ZERO_SHA ? before : event.repository.default_branch;
  const settings = await loadSettings(gh, owner, repo, trustedRef);
  const scanner = new CommitScanner(gh, detector);
  const since = before && before !== ZERO_SHA ? before : null;
  // A new branch has nothing to diff against: read every file once.
  const findings = await scanner.scan(owner, repo, after, { since, ignorePaths: settings.ignorePaths, full: !since });

  let allVerified = null;
  if (settings.requireVerifiedCommits && isProtected(settings, branch) && since) {
    const cmp = await gh.get(`/repos/${owner}/${repo}/compare/${since}...${after}`, { allow404: true });
    allVerified = (cmp?.commits ?? []).every((c) => c.commit?.verification?.verified === true);
  }

  const decision = decide({
    findings,
    branch,
    pusher,
    allVerified,
    byBot: pusher !== null && botLogins.includes(pusher),
    settings,
  });
  if (decision.action === 'none') return { ...decision, findings };

  const fix = new Remediator(gh, { dryRun });
  let did = 'Reported only. Nothing was changed.';
  let heldBranch = null;
  let discarded = [];
  let repair = null;

  if (decision.action === 'reset' && isGuardBranch(branch)) {
    // A guard branch (cleaning or held commits) overwritten with malware goes
    // back to the commit before the push when that one is clean; it is never
    // repaired or deleted.
    const target = await fix.cleanTarget(scanner, owner, repo, since, { depth: 0, ignorePaths: settings.ignorePaths });
    if (target) {
      discarded = await commitsBetween(gh, owner, repo, target, after);
      await fix.reset(owner, repo, branch, target);
      did = `Guard branch was overwritten with malware; restored to its clean commit \`${target}\`. Check the pull request before merging.`;
    } else {
      did = 'This guard branch has no clean commit to go back to; it is never repaired or deleted automatically. Close its pull request and check it by hand.';
    }
  } else if (decision.action === 'reset') {
    // Go back only to the commit before this push: if that one is infected too,
    // the infection is older than the push and going further back would throw
    // away real work, so a cleaning pull request is opened instead.
    const target = await fix.cleanTarget(scanner, owner, repo, since, { depth: 0, ignorePaths: settings.ignorePaths });
    if (!target && shouldRepair(settings, branch, event.repository.default_branch))
      repair = await new Repairer(gh, detector, { dryRun }).open(owner, repo, branch, after, findings, {
        ignorePaths: settings.ignorePaths,
        rulesVersion: detector.rules.version,
      });
    if (target) {
      discarded = await commitsBetween(gh, owner, repo, target, after);
      await fix.reset(owner, repo, branch, target);
      did = `Branch moved back to clean commit \`${target}\`.`;
    } else if (repair) {
      did = repair.prOpened
        ? 'The commit before this push was already infected, so a pull request that removes the malware was opened. The branch is still infected until it is merged.'
        : 'The commit before this push was already infected, so a cleaning branch was prepared. The branch is still infected until it is merged.';
    } else if (!isDefault(branch) && settings.repair === 'pr') {
      did = SIDE_BRANCH_ADVICE;
    } else if (!isDefault(branch)) {
      await fix.remove(owner, repo, branch);
      did = 'No clean commit was found nearby, so the branch was deleted. The commits stay reachable by id.';
    } else {
      did = 'No clean commit was found nearby on the default branch. Nothing was changed: push a cleaning commit by hand.';
    }
  } else if (decision.action === 'hold' && since) {
    heldBranch = await fix.hold(owner, repo, branch, after, since);
    did = `Pushed commits moved to \`${heldBranch}\`; \`${branch}\` is back at \`${since}\`.`;
  }

  const report = renderReport({
    owner,
    repo,
    branch,
    sha: after,
    pusher,
    action: dryRun ? `(dry run) ${did}` : did,
    reason: decision.reason,
    findings,
    discarded,
    heldBranch,
    repair,
    mentionPusher: settings.mentionPusher,
    rulesVersion: detector.rules.version,
  });
  const target = reportTarget(settings, owner, repo, event.repository.private === true);
  const url = dryRun ? null : await sendReport(gh, target, report).catch(() => null);
  return { ...decision, did, heldBranch, repair, infected: isInfected(findings), findings, reportUrl: url, report };
}

async function commitsBetween(gh, owner, repo, from, to) {
  const cmp = await gh.get(`/repos/${owner}/${repo}/compare/${from}...${to}`, { allow404: true });
  return (cmp?.commits ?? []).map((c) => `- \`${c.sha}\` ${c.commit.message.split('\n')[0]}`);
}
