// In-memory GitHub for tests: commits, branches, blobs, issues.
import { createHash } from 'node:crypto';

const sha1 = (s) => createHash('sha1').update(s).digest('hex');

export class FakeGitHub {
  constructor({ owner = 'acme', repo = 'app', defaultBranch = 'main', isPrivate = true } = {}) {
    this.owner = owner;
    this.repo = repo;
    this.defaultBranch = defaultBranch;
    this.isPrivate = isPrivate;
    this.commits = new Map(); // sha -> { files: {path: content}, parent, message, verified }
    this.refs = new Map(); // branch -> sha
    this.issues = [];
    this.calls = [];
  }

  /** Adds a commit on top of `parent` with file changes (null deletes). */
  commit(parent, changes, { message = 'change', verified = false } = {}) {
    const files = { ...(parent ? this.commits.get(parent).files : {}), ...changes };
    for (const [k, v] of Object.entries(files)) if (v === null) delete files[k];
    const sha = sha1(JSON.stringify([parent, files, message, this.commits.size]));
    this.commits.set(sha, { files, parent, message, verified });
    return sha;
  }

  blobSha(content) {
    return sha1('blob:' + content);
  }

  async get(path, opts) {
    return this.request('GET', path, undefined, opts);
  }

  async all(path) {
    return (await this.get(path)) ?? [];
  }

  async file(owner, repo, path, ref) {
    const sha = this.refs.get(ref) ?? ref;
    return this.commits.get(sha)?.files[path] ?? null;
  }

  async request(method, path, body, { allow404 = false } = {}) {
    this.calls.push(`${method} ${path}`);
    const base = `/repos/${this.owner}/${this.repo}`;
    const notFound = () => {
      if (allow404) return null;
      const e = new Error('GitHub API 404');
      e.status = 404;
      throw e;
    };
    let m;
    if (method === 'GET' && (m = path.match(new RegExp(`^${base}/git/trees/(\\w+)`)))) {
      const c = this.commits.get(m[1]);
      if (!c) return notFound();
      return {
        truncated: false,
        tree: Object.entries(c.files).map(([p, content]) => ({
          path: p,
          type: 'blob',
          sha: this.blobSha(content),
          size: Buffer.byteLength(content),
        })),
      };
    }
    if (method === 'GET' && (m = path.match(new RegExp(`^${base}/git/blobs/(\\w+)$`)))) {
      for (const c of this.commits.values())
        for (const content of Object.values(c.files))
          if (this.blobSha(content) === m[1])
            return { content: Buffer.from(content).toString('base64'), encoding: 'base64' };
      return notFound();
    }
    if (method === 'GET' && (m = path.match(new RegExp(`^${base}/compare/(\\w+)\\.\\.\\.(\\w+)$`)))) {
      const [from, to] = [m[1], m[2]];
      const chain = [];
      for (let s = to; s && s !== from; s = this.commits.get(s)?.parent) chain.unshift(s);
      const a = this.commits.get(from)?.files ?? {};
      const b = this.commits.get(to)?.files ?? {};
      const files = Object.keys(b)
        .filter((p) => a[p] !== b[p])
        .map((p) => ({ filename: p, status: a[p] === undefined ? 'added' : 'modified' }));
      return {
        files,
        commits: chain.map((s) => ({
          sha: s,
          commit: { message: this.commits.get(s).message, verification: { verified: this.commits.get(s).verified } },
        })),
      };
    }
    if (method === 'GET' && (m = path.match(new RegExp(`^${base}/commits/(\\w+)$`)))) {
      const c = this.commits.get(m[1]);
      if (!c) return notFound();
      const prev = c.parent ? this.commits.get(c.parent).files : {};
      return {
        sha: m[1],
        parents: c.parent ? [{ sha: c.parent }] : [],
        files: Object.keys(c.files)
          .filter((p) => prev[p] !== c.files[p])
          .map((p) => ({ filename: p, status: 'modified' })),
      };
    }
    if (method === 'PATCH' && (m = path.match(new RegExp(`^${base}/git/refs/heads/(.+)$`)))) {
      this.refs.set(decodeURIComponent(m[1]), body.sha);
      return { ref: m[1] };
    }
    if (method === 'DELETE' && (m = path.match(new RegExp(`^${base}/git/refs/heads/(.+)$`)))) {
      this.refs.delete(decodeURIComponent(m[1]));
      return null;
    }
    if (method === 'POST' && path === `${base}/git/refs`) {
      this.refs.set(body.ref.replace('refs/heads/', ''), body.sha);
      return { ref: body.ref };
    }
    if (method === 'POST' && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/issues$/))) {
      this.issues.push({ repo: `${m[1]}/${m[2]}`, ...body });
      return { html_url: `https://github.com/${m[1]}/${m[2]}/issues/${this.issues.length}` };
    }
    // --- endpoints used by the sweep ---
    const bare = path.split('?')[0];
    if (method === 'GET' && bare === `/users/${this.owner}`) return { login: this.owner, type: 'Organization' };
    if (method === 'GET' && bare === `/orgs/${this.owner}/repos`)
      return [{ name: this.repo, owner: { login: this.owner }, default_branch: this.defaultBranch, archived: false, private: this.isPrivate }];
    if (method === 'GET' && bare === `${base}/branches`)
      return [...this.refs].map(([name, sha]) => ({ name, commit: { sha } }));
    if (method === 'GET' && bare === `${base}/activity`) return [{ actor: { login: 'mallory' } }];
    if ((m = bare.match(/^\/repos\/([^/]+)\/([^/]+)\/contents\/state\.json$/))) {
      if (method === 'GET') return this.state ? { sha: 'state1', content: Buffer.from(this.state).toString('base64') } : notFound();
      if (method === 'PUT') {
        this.state = Buffer.from(body.content, 'base64').toString('utf8');
        return {};
      }
    }
    return notFound();
  }

  /** A push event like GitHub sends it. */
  pushEvent(branch, before, after, sender = 'alice') {
    return {
      ref: `refs/heads/${branch}`,
      before,
      after,
      deleted: false,
      sender: { login: sender, type: 'User' },
      repository: {
        name: this.repo,
        owner: { login: this.owner },
        default_branch: this.defaultBranch,
        private: this.isPrivate,
      },
    };
  }
}

/** Builds known-bad samples at runtime so no test file contains a real signature. */
export const samples = {
  loaderGlobal: () => Buffer.from('Z2xvYmFsWychJ10=', 'base64').toString('utf8') + "='8-&&';",
  v1Marker: () => Buffer.from('cm1jZWolb3RiJQ==', 'base64').toString('utf8'),
  badPackage: () => Buffer.from('dGFpbHdpbmRjc3Mtc3R5bGUtYW5pbWF0ZQ==', 'base64').toString('utf8'),
};
