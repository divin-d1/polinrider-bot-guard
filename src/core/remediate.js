// Actions on branches. The bot moves branch pointers; it never rewrites,
// reverts or deletes commits, so everything stays recoverable by commit id.
import { isInfected } from './detect.js';
import { refPath, ZERO_SHA } from './github.js';

export class Remediator {
  /** @param {import('./github.js').GitHub} gh @param {{ dryRun?: boolean }} [opts] */
  constructor(gh, { dryRun = false } = {}) {
    this.gh = gh;
    this.dryRun = dryRun;
  }

  async reset(owner, repo, branch, sha) {
    if (this.dryRun) return;
    await this.gh.request('PATCH', `/repos/${owner}/${repo}/git/refs/${refPath(branch)}`, { sha, force: true });
  }

  async remove(owner, repo, branch) {
    if (this.dryRun) return;
    await this.gh.request('DELETE', `/repos/${owner}/${repo}/git/refs/${refPath(branch)}`);
  }

  /** Keeps a clean but unauthorised push on its own branch, then resets the original. */
  async hold(owner, repo, branch, pushedSha, previousSha) {
    const held = `guard/held/${branch}-${pushedSha.slice(0, 7)}`;
    if (!this.dryRun) {
      await this.gh.request('POST', `/repos/${owner}/${repo}/git/refs`, { ref: `refs/heads/${held}`, sha: pushedSha });
      await this.reset(owner, repo, branch, previousSha);
    }
    return held;
  }

  /**
   * Finds the commit to go back to: the given candidate if clean, else up to
   * `depth` first parents (default 0: only the candidate, so no real work is
   * thrown away). Returns null when nothing clean is near.
   * @param {import('./scan.js').CommitScanner} scanner
   */
  async cleanTarget(scanner, owner, repo, candidate, { depth = 0, ignorePaths = [] } = {}) {
    let sha = candidate && candidate !== ZERO_SHA ? candidate : null;
    for (let i = 0; sha && i <= depth; i++) {
      if (!isInfected(await scanner.scan(owner, repo, sha, { ignorePaths }))) return sha;
      const c = await this.gh.get(`/repos/${owner}/${repo}/commits/${sha}`);
      sha = c.parents?.[0]?.sha ?? null;
    }
    return null;
  }
}
