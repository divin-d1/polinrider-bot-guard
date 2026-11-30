// In-memory GitHub for tests: commits, branches, blobs, issues.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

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
    this.pulls = [];
    this.trees = new Map(); // tree id -> files (trees created through the API)
    this.pullsAllowed = true; // false = like a repository that does not let Actions open PRs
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

  /** Like GitHub's /tarball: every file except those marked export-ignore. */
  async archive(owner, repo, sha) {
    this.calls.push(`GET /repos/${owner}/${repo}/tarball/${sha}`);
    const c = this.commits.get(sha);
    if (!c) throw Object.assign(new Error('GitHub API 404'), { status: 404 });
    const files = Object.entries(c.files).filter(([p]) => !(this.exportIgnore ?? new Set()).has(p));
    return makeTarGz(files, `${owner}-${repo}-${sha.slice(0, 7)}`);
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
      const name = body.ref.replace('refs/heads/', '');
      if (this.refs.has(name)) throw Object.assign(new Error('GitHub API 422'), { status: 422 });
      this.refs.set(name, body.sha);
      return { ref: body.ref };
    }
    if (method === 'GET' && (m = path.match(new RegExp(`^${base}/git/commits/(\\w+)$`)))) {
      if (!this.commits.has(m[1])) return notFound();
      return { sha: m[1], tree: { sha: `tree-${m[1]}` } };
    }
    if (method === 'POST' && path === `${base}/git/trees`) {
      const baseFiles = this.trees.get(body.base_tree) ?? this.commits.get(body.base_tree.replace(/^tree-/, ''))?.files ?? {};
      const files = { ...baseFiles };
      for (const e of body.tree) {
        if (e.sha === null) delete files[e.path];
        else files[e.path] = e.content;
      }
      const id = sha1('tree:' + JSON.stringify(files));
      this.trees.set(id, files);
      return { sha: id };
    }
    if (method === 'POST' && path === `${base}/git/commits`) {
      const files = this.trees.get(body.tree);
      const sha = sha1(JSON.stringify([body.parents, files, body.message, this.commits.size]));
      this.commits.set(sha, { files, parent: body.parents[0], message: body.message, verified: false });
      return { sha };
    }
    if (path.split('?')[0] === `${base}/pulls`) {
      if (method === 'GET') {
        const head = decodeURIComponent(new URL('http://x' + path).searchParams.get('head') ?? '').split(':')[1];
        return this.pulls.filter((p) => p.head === head);
      }
      if (method === 'POST') {
        if (!this.pullsAllowed) throw Object.assign(new Error('GitHub API 403'), { status: 403 });
        this.pulls.push(body);
        return { html_url: `https://github.com/${this.owner}/${this.repo}/pull/${this.pulls.length}` };
      }
    }
    if (method === 'POST' && (m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/issues$/))) {
      this.issues.push({ repo: `${m[1]}/${m[2]}`, ...body });
      return { html_url: `https://github.com/${m[1]}/${m[2]}/issues/${this.issues.length}` };
    }
    // --- endpoints used by the sweep ---
    const bare = path.split('?')[0];
    if (method === 'GET' && bare === base)
      return { name: this.repo, owner: { login: this.owner }, default_branch: this.defaultBranch, private: this.isPrivate };
    if (method === 'GET' && bare === `/users/${this.owner}`) return { login: this.owner, type: 'Organization' };
    if (method === 'GET' && bare === `/orgs/${this.owner}/repos`)
      return [{ name: this.repo, owner: { login: this.owner }, default_branch: this.defaultBranch, archived: false, private: this.isPrivate }];
    if (method === 'GET' && bare === `${base}/branches`)
      return [...this.refs].map(([name, sha]) => ({ name, commit: { sha } }));
    if (method === 'GET' && bare === `${base}/activity`) return [{ actor: { login: 'mallory' } }];
    if ((m = bare.match(/^\/repos\/([^/]+)\/([^/]+)\/contents\/dry-run-report\.md$/))) {
      if (method === 'GET') return this.dryRunReport ? { sha: 'dr1' } : notFound();
      if (method === 'PUT') {
        this.dryRunReport = Buffer.from(body.content, 'base64').toString('utf8');
        return {};
      }
    }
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

/** Minimal tar.gz writer in GitHub's layout: a global pax header, a top folder, pax headers for long paths. */
export function makeTarGz(files, top = 'acme-app-1234567') {
  const blocks = [];
  const header = (name, size, type) => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0);
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(size.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(type, 156);
    h.write('ustar\0' + '00', 257);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    return h;
  };
  const entry = (name, data, type) => {
    blocks.push(header(name, data.length, type), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  };
  entry('pax_global_header', Buffer.from('52 comment=0123456789012345678901234567890123456789\n'), 'g');
  entry(`${top}/`, Buffer.alloc(0), '5');
  for (const [path, content] of files) {
    const name = `${top}/${path}`;
    const data = Buffer.from(content);
    if (name.length > 100) {
      const rec = ` path=${name}\n`;
      let len = rec.length + 2;
      if (String(len).length + rec.length !== len) len = String(len + 1).length + rec.length;
      entry('PaxHeader', Buffer.from(`${len}${rec}`), 'x');
    }
    entry(name.slice(0, 100), data, '0');
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

/** Builds known-bad samples at runtime so no test file contains a real signature. */
export const samples = {
  loaderGlobal: () => Buffer.from('Z2xvYmFsWychJ10=', 'base64').toString('utf8') + "='8-&&';",
  v1Marker: () => Buffer.from('cm1jZWolb3RiJQ==', 'base64').toString('utf8'),
  /** Harmless Python shaped like the EtherHiding dropper: reads a transaction, hex-decodes it, runs it. */
  pythonChainLoader: () => Buffer.from('aW1wb3J0IGpzb24sIHN1YnByb2Nlc3MsIHVybGxpYi5yZXF1ZXN0CnR4ID0ganNvbi5sb2FkKHVybGxpYi5yZXF1ZXN0LnVybG9wZW4oJ2h0dHBzOi8vZXhhbXBsZS5pbnZhbGlkL2dldEFkZHJlc3NUcmFuc2FjdGlvbnMveCcpKQpzcmMgPSBieXRlcy5mcm9taGV4KHR4WydpbnB1dCddWzI6XSkuZGVjb2RlKCkKc3VicHJvY2Vzcy5ydW4oWydub2RlJywgJy1lJywgc3JjXSkK', 'base64').toString('utf8'),
  /** Ordinary dapp code: reads the chain and decodes hex, but runs nothing. */
  dappRead: () => Buffer.from('Y29uc3QgcmF3ID0gYXdhaXQgcHJvdmlkZXIuc2VuZCgnZXRoX2NhbGwnLCBbY2FsbF0pOwpleHBvcnQgY29uc3QgbGFiZWwgPSBoZXhUb1N0cmluZyhyYXcpOwo=', 'base64').toString('utf8'),
  /** The dead-drop wallet of the Python variant (PR-C2-007). */
  dropWallet: () => Buffer.from('MHgzYjE1NzQ0MTc1MjRjMTFhNzQwM2M0YjIzMkNBY0JiMzIwQ2NlQkM2', 'base64').toString('utf8'),
  badPackage: () => Buffer.from('dGFpbHdpbmRjc3Mtc3R5bGUtYW5pbWF0ZQ==', 'base64').toString('utf8'),
};
