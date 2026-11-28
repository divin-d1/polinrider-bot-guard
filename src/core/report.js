// Reports become GitHub issues, so admins get GitHub's normal notifications
// and the pusher is notified through the @mention.

/**
 * @param {object} r
 * @param {string} r.owner @param {string} r.repo @param {string} r.branch
 * @param {string} r.sha             the pushed (or found) tip
 * @param {string|null} r.pusher     GitHub login that pushed
 * @param {string} r.action          what the bot did, in words
 * @param {string} r.reason
 * @param {import('./detect.js').Finding[]} r.findings
 * @param {string[]} [r.discarded]   commits taken off the branch
 * @param {string|null} [r.heldBranch]
 * @param {{ url: string|null, prOpened: boolean, manual: string[] }|null} [r.repair]  cleaning pull request
 * @param {boolean} r.mentionPusher
 * @param {string} r.rulesVersion
 */
export function renderReport(r) {
  const who = r.pusher ? (r.mentionPusher ? `@${r.pusher}` : r.pusher) : 'unknown (found by the scheduled check)';
  const rows = r.findings
    .filter((f) => f.confidence !== 'info')
    .map((f) => `| \`${f.path}\` | ${f.message} | ${f.confidence} | ${f.rule} |`);
  const title = `PolinRider Guard: ${r.reason} ${r.owner}/${r.repo}@${r.branch}`;
  const body = [
    `**Repository:** \`${r.owner}/${r.repo}\`  `,
    `**Branch:** \`${r.branch}\`  `,
    `**Commit:** \`${r.sha}\`  `,
    `**Pushed by:** ${who}  `,
    `**What the guard did:** ${r.action}`,
    '',
    rows.length ? ['| File | Finding | Confidence | Rule |', '| --- | --- | --- | --- |', ...rows].join('\n') : '_No file findings._',
    '',
    r.heldBranch ? `The pushed commits are kept on \`${r.heldBranch}\`. An authorised person can review and merge them.\n` : '',
    r.repair
      ? [
          !r.repair.url
            ? `**Cleaning pull request:** would be opened with ${r.repair.changes?.length ?? 0} fix(es) (dry run).`
            : r.repair.prOpened
            ? `**Cleaning pull request:** ${r.repair.url}. Review the diff on GitHub and merge it; the rest of the work on the branch is kept.`
            : `**Cleaning branch ready:** ${r.repair.url}. GitHub did not let the guard open the pull request (allow it in Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests"), so open it from that link.`,
          r.repair.manual.length ? `\nStill to do by hand:\n${r.repair.manual.map((m) => `- ${m}`).join('\n')}` : '',
          '',
        ].join('\n')
      : '',
    r.discarded?.length ? `**Commits taken off the branch** (recover real work by hand, without the payload):\n${r.discarded.join('\n')}\n` : '',
    '### What to do now',
    r.findings.some((f) => f.confidence === 'high')
      ? [
          '1. Do not check out, build or open the infected commit. It stays reachable by id for investigation only.',
          `2. The machine of the account that pushed is likely infected. ${who} should stop using it for development until it is rebuilt.`,
          '3. Revoke that account\'s tokens and sessions from a clean device: GitHub → Settings → Sessions, Applications, Personal access tokens.',
          '4. Rotate secrets that any build of this commit could read.',
        ].join('\n')
      : 'Review the held commits and merge them if they are expected.',
    '',
    `<sub>polinrider-bot-guard · rules ${r.rulesVersion}</sub>`,
  ].join('\n');
  return { title, body };
}

/** Opens the report as an issue. Returns the issue URL or null. */
export async function sendReport(gh, target, report) {
  if (!target) return null;
  const [owner, repo] = target.split('/');
  const issue = await gh.request('POST', `/repos/${owner}/${repo}/issues`, {
    title: report.title.slice(0, 250),
    body: report.body,
    labels: ['polinrider-guard'],
  });
  return issue?.html_url ?? null;
}

/** Where reports go: settings.reportRepo, else the repository itself when it is private. */
export function reportTarget(settings, owner, repo, isPrivate) {
  if (settings.reportRepo) return settings.reportRepo;
  return isPrivate ? `${owner}/${repo}` : null;
}
