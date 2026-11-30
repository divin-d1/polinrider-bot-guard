// Repair: instead of moving a branch back (which loses the work done since the
// infection), build one commit on top of the infected tip that removes the
// malware, put it on guard/repair/<branch>-<sha7> and open a pull request.
// Used when there is no clean commit to go back to: the guard was installed
// after the repository was infected, or the infection is older than the push.
//
// repairContent() is pure and fully tested; Repairer does the GitHub calls.
import { basename } from 'node:path';
import { isInfected } from './detect.js';
import { isProtected, matches } from './settings.js';

const DELETE_RULES = /^(PR-FN-|H-FAKE-FONT)/;
const WORKFLOW_DIR = /^\.github\/workflows\//;

/**
 * Removes the malware from one file.
 * @param {string} path
 * @param {string} text
 * @param {import('./detect.js').Detector} detector
 * @returns {{ text: string|null, fixed: string[], manual: string[] }}
 *   text: the new content, or null to delete the file; unchanged text means nothing to fix.
 */
export function repairContent(path, text, detector) {
  const name = basename(path);
  const fixed = [];
  const manual = [];

  if (name === 'package.json') return repairPackage(text, detector);

  if (name === '.gitignore') {
    const bats = [...detector.rules.fileNames.keys()].filter((n) => n.endsWith('.bat'));
    const lines = text.split('\n');
    const kept = lines.filter((l) => !bats.some((n) => l.trim() === n || l.trim() === `/${n}`));
    if (kept.length !== lines.length) fixed.push('removed the lines that hid the malware push script');
    return { text: kept.join('\n'), fixed, manual };
  }

  if (/(^|\/)\.vscode\/tasks\.json$/.test(path)) {
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { text: null, fixed: ['deleted the auto-run VS Code tasks file (it could not be read safely)'], manual };
    }
    const tasks = Array.isArray(json.tasks) ? json.tasks : [];
    const keep = tasks.filter((t) => t?.runOptions?.runOn !== 'folderOpen');
    if (keep.length === tasks.length) return { text, fixed, manual };
    if (!keep.length) return { text: null, fixed: ['deleted the VS Code task that ran when the folder was opened'], manual };
    fixed.push('removed the VS Code task that ran when the folder was opened');
    return { text: JSON.stringify({ ...json, tasks: keep }, null, 2) + '\n', fixed, manual };
  }

  // Code and config files: cut code hidden after long runs of spaces, then
  // drop whole lines that carry known markers, command servers or loaders.
  let out = text;
  const hidden = out.replace(/[ \t]{100,}\S[^\n]*/g, '');
  if (hidden !== out) {
    fixed.push('removed code hidden after a long run of spaces');
    out = hidden;
  }
  const lines = out.split('\n');
  const kept = lines.filter((l) => !detector.maliciousLine(l));
  if (kept.length !== lines.length) {
    fixed.push(`removed ${lines.length - kept.length} line(s) with known PolinRider code`);
    out = kept.join('\n');
  }
  if (out !== text) out = out.replace(/\n{3,}$/, '\n\n').replace(/[ \t]+$/gm, '');
  return { text: out, fixed, manual };
}

function repairPackage(text, detector) {
  const fixed = [];
  const manual = [];
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    return { text, fixed, manual: ['package.json could not be read; fix it by hand'] };
  }
  const prefix = /(^|&&|;|\|\|)(\s*)node\s+(?:\.\/)?([\w.-]+)\s*&&\s*/;
  const scripts = { ...(pkg.scripts ?? {}) };
  for (const [key, value] of Object.entries(scripts)) {
    if (typeof value !== 'string') continue;
    let v = value;
    for (let m; (m = v.match(prefix)) && !m[3].includes('/'); ) v = v.replace(prefix, '$1$2');
    if (v !== value) {
      scripts[key] = v.trim();
      fixed.push(`script "${key}": removed the loader that ran before the real command`);
    }
    if (/curl\s[^\n]*\|\s*(sh|bash)\b|iwr\s[^\n]*\|\s*iex\b/i.test(v))
      manual.push(`script "${key}" downloads and runs code; check and fix it by hand`);
  }
  const removed = [];
  const next = { ...pkg, scripts: pkg.scripts ? scripts : undefined };
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    if (!pkg[field]) continue;
    next[field] = { ...pkg[field] };
    for (const p of Object.keys(pkg[field]))
      if (detector.rules.npmPackages.has(p)) {
        delete next[field][p];
        removed.push(p);
      }
  }
  if (removed.length) {
    fixed.push(`removed malicious package(s): ${removed.join(', ')}`);
    manual.push('regenerate the lockfile (npm install --ignore-scripts) on a clean machine after merging');
  }
  if (!fixed.length) return { text, fixed, manual };
  const indent = text.match(/^\{\r?\n([ \t]+)/)?.[1] ?? (text.includes('\n') ? '  ' : undefined);
  return { text: JSON.stringify(next, null, indent) + (text.endsWith('\n') ? '\n' : ''), fixed, manual };
}

/**
 * Plans the repair of a whole commit: one entry per infected file.
 * @param {import('./detect.js').Finding[]} findings
 * @param {(path: string) => Promise<string|null>} read  file content at the infected tip
 * @param {import('./detect.js').Detector} detector
 * @param {string[]} [ignorePaths]
 */
export async function planRepair(findings, read, detector, ignorePaths = []) {
  const byPath = new Map();
  const manualOnly = new Set();
  for (const f of findings) {
    if (f.confidence === 'info' || f.path.startsWith('(')) continue;
    // Only certain findings are cleaned: a suspicious-only file (for example a
    // security tool listing PolinRider strings) is never edited, only listed.
    if (f.confidence !== 'high') {
      if (!findings.some((g) => g.path === f.path && g.confidence === 'high')) manualOnly.add(f.path);
      continue;
    }
    if (ignorePaths.some((g) => matches(g, f.path))) continue;
    byPath.set(f.path, [...(byPath.get(f.path) ?? []), f]);
  }
  /** @type {{ path: string, content: string|null, fixed: string[] }[]} */
  const changes = [];
  const manual = [...manualOnly].map((p) => `\`${p}\`: suspicious, not changed; review it`);
  for (const [path, fs] of byPath) {
    if (WORKFLOW_DIR.test(path)) {
      manual.push(`\`${path}\`: workflow files are not changed automatically; fix it by hand`);
      continue;
    }
    if (fs.some((f) => f.rule === 'H-CHAIN-LOADER')) {
      // A loader spans a whole block (and is often imported elsewhere); editing it
      // line by line could leave it half-working. Listed for a person to remove.
      manual.push(`\`${path}\`: runs code fetched from a blockchain transaction; remove the loader and anything importing it by hand`);
      continue;
    }
    if (fs.some((f) => DELETE_RULES.test(f.rule))) {
      changes.push({ path, content: null, fixed: ['deleted (malware file)'] });
      continue;
    }
    const text = await read(path);
    if (text === null) {
      manual.push(`\`${path}\`: could not be read; check it by hand`);
      continue;
    }
    const r = repairContent(path, text, detector);
    manual.push(...r.manual.map((m) => `\`${path}\`: ${m}`));
    if (r.text === text) {
      const high = fs.some((f) => f.confidence === 'high');
      manual.push(`\`${path}\`: ${high ? 'malware could not be removed automatically' : 'suspicious, review it'} (${fs.map((f) => f.rule).join(', ')})`);
      continue;
    }
    if (r.text !== null) {
      const left = detector.inspectContent(path, Buffer.from(r.text));
      if (isInfected(left)) manual.push(`\`${path}\`: partly cleaned, still contains ${left.filter((f) => f.confidence === 'high').map((f) => f.rule).join(', ')}`);
    }
    changes.push({ path, content: r.text, fixed: r.fixed });
  }
  return { changes, manual };
}

export class Repairer {
  /**
   * @param {import('./github.js').GitHub} gh
   * @param {import('./detect.js').Detector} detector
   * @param {{ dryRun?: boolean }} [opts]
   */
  constructor(gh, detector, { dryRun = false } = {}) {
    this.gh = gh;
    this.detector = detector;
    this.dryRun = dryRun;
  }

  /**
   * Builds the cleaning commit on top of `sha` and opens a pull request into `branch`.
   * Returns null when nothing could be fixed automatically.
   * @returns {Promise<null | { branch: string, url: string|null, prOpened: boolean, changes: {path: string, content: string|null, fixed: string[]}[], manual: string[] }>}
   */
  async open(owner, repo, branch, sha, findings, { ignorePaths = [], rulesVersion = '' } = {}) {
    const base = `/repos/${owner}/${repo}`;
    const tree = await this.gh.get(`${base}/git/trees/${sha}?recursive=1`);
    const entries = new Map(tree.tree.filter((e) => e.type === 'blob').map((e) => [e.path, e]));
    const read = async (path) => {
      const e = entries.get(path);
      if (!e) return null;
      const blob = await this.gh.get(`${base}/git/blobs/${e.sha}`);
      return Buffer.from(blob.content, blob.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
    };
    const { changes, manual } = await planRepair(findings, read, this.detector, ignorePaths);
    if (!changes.length) return null;

    const head = `guard/repair/${branch}-${sha.slice(0, 7)}`;
    const compare = `https://github.com/${owner}/${repo}/compare/${branch}...${head}`;
    const result = { branch: head, url: null, prOpened: false, changes, manual };
    if (this.dryRun) return result;

    const existing = await this.gh.get(`${base}/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}`, { allow404: true });
    if (Array.isArray(existing) && existing[0]) return { ...result, url: existing[0].html_url, prOpened: true };

    const commit = await this.gh.get(`${base}/git/commits/${sha}`);
    const newTree = await this.gh.request('POST', `${base}/git/trees`, {
      base_tree: commit.tree.sha,
      tree: changes.map((c) => ({
        path: c.path,
        mode: entries.get(c.path)?.mode ?? '100644',
        type: 'blob',
        ...(c.content === null ? { sha: null } : { content: c.content }),
      })),
    });
    const fixCommit = await this.gh.request('POST', `${base}/git/commits`, {
      message: `Remove PolinRider malware\n\n${changes.map((c) => `- ${c.path}: ${c.fixed.join('; ')}`).join('\n')}`,
      tree: newTree.sha,
      parents: [sha],
    });
    try {
      await this.gh.request('POST', `${base}/git/refs`, { ref: `refs/heads/${head}`, sha: fixCommit.sha });
    } catch (e) {
      if (e.status !== 422) throw e; // 422: the repair branch already exists
    }

    try {
      const pr = await this.gh.request('POST', `${base}/pulls`, {
        title: `PolinRider Guard: remove malware from ${branch}`,
        head,
        base: branch,
        body: renderPullBody({ branch, sha, changes, manual, rulesVersion }),
      });
      return { ...result, url: pr.html_url, prOpened: true };
    } catch (e) {
      // GitHub refuses PRs from the job token unless the repository allows it
      // (Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests").
      if (e.status !== 403 && e.status !== 422) throw e;
      return { ...result, url: compare };
    }
  }
}

export function renderPullBody({ branch, sha, changes, manual, rulesVersion }) {
  return [
    `\`${branch}\` was already infected at \`${sha}\`, with no clean commit to go back to. This pull request removes the malware and keeps all other work.`,
    '',
    '### Changes',
    ...changes.map((c) => `- \`${c.path}\`: ${c.fixed.join('; ')}`),
    '',
    manual.length ? ['### Still to do by hand', ...manual.map((m) => `- ${m}`), ''].join('\n') : '',
    '### Before merging',
    '- Review the diff here on GitHub. Do **not** check out, install or build the infected branch on your machine.',
    '- Every removal is visible in the diff; nothing else is changed.',
    '- After merging, follow the steps in the guard report: the machine that pushed the malware must be cleaned and its tokens revoked, or it will come back.',
    '',
    `<sub>polinrider-bot-guard · rules ${rulesVersion}</sub>`,
  ].join('\n');
}

export const isGuardBranch = (branch) => branch.startsWith('guard/');

/** Whether this branch gets a cleaning pull request (old side branches are better deleted). */
export const shouldRepair = (settings, branch, defaultBranch) =>
  settings.repair === 'pr' &&
  (settings.repairBranches === 'all' || branch === defaultBranch || isProtected(settings, branch));

export const SIDE_BRANCH_ADVICE =
  'Infected side branch: no cleaning pull request (those go to the default and protected branches). Delete it, or merge the cleaned default branch into it.';
