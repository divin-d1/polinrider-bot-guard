// Scans a commit through the GitHub API, without cloning or running anything.
// Reads: every path (file-name rules), files PolinRider targets (configs,
// package.json, .gitignore, .vscode, fonts), and every file the push changed.
import { MAX_BYTES } from './detect.js';
import { matches } from './settings.js';

export class CommitScanner {
  /**
   * @param {import('./github.js').GitHub} gh
   * @param {import('./detect.js').Detector} detector
   * @param {{ cleanBlobs?: Set<string> }} [opts] blob ids already known clean (cache)
   */
  constructor(gh, detector, { cleanBlobs = new Set() } = {}) {
    this.gh = gh;
    this.detector = detector;
    this.cleanBlobs = cleanBlobs;
  }

  /**
   * @param {string} owner @param {string} repo @param {string} sha
   * @param {{ since?: string|null, ignorePaths?: string[] }} [opts] since = previous tip to diff against
   * @returns {Promise<import('./detect.js').Finding[]>}
   */
  async scan(owner, repo, sha, { since = null, ignorePaths = [] } = {}) {
    const base = `/repos/${owner}/${repo}`;
    const tree = await this.gh.get(`${base}/git/trees/${sha}?recursive=1`);
    const ignored = (p) => ignorePaths.some((g) => matches(g, p));
    const blobs = new Map();
    const findings = [];
    for (const e of tree.tree) {
      if (e.type !== 'blob' || ignored(e.path)) continue;
      blobs.set(e.path, e);
      findings.push(...this.detector.inspectPath(e.path));
    }
    if (tree.truncated)
      findings.push({ path: '(repository)', rule: 'TREE-TRUNCATED', message: 'Repository too large; partly checked.', confidence: 'info' });

    // Targeted files are always read; fonts only on a full scan (they are many
    // and large) or when the push changed them.
    const isFont = (p) => /\.(woff2?|ttf|otf)$/i.test(p);
    const toRead = new Set(
      [...blobs.keys()].filter((p) => this.detector.alwaysRead(p) && (!since || !isFont(p))),
    );
    const diff = since
      ? await this.gh.get(`${base}/compare/${since}...${sha}`, { allow404: true })
      : await this.gh.get(`${base}/commits/${sha}`, { allow404: true });
    const changed = diff?.files ?? [];
    for (const f of changed) if (f.status !== 'removed' && blobs.has(f.filename)) toRead.add(f.filename);
    if (changed.length >= 300)
      findings.push({
        path: '(push)',
        rule: 'DIFF-TRUNCATED',
        message: 'Very large push: GitHub lists only the first 300 changed files. Targeted files were still checked; run the gate in CI for full coverage.',
        confidence: 'info',
      });

    for (const path of toRead) {
      const e = blobs.get(path);
      if (!e || e.size > MAX_BYTES || this.cleanBlobs.has(e.sha)) continue;
      const blob = await this.gh.get(`${base}/git/blobs/${e.sha}`);
      const buf = Buffer.from(blob.content, blob.encoding === 'base64' ? 'base64' : 'utf8');
      const fs = this.detector.inspectContent(path, buf);
      findings.push(...fs);
      if (!fs.some((f) => f.confidence !== 'info')) this.cleanBlobs.add(e.sha);
    }
    return findings;
  }
}
