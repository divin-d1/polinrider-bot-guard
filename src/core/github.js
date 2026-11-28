// Minimal GitHub REST client: retries on rate limits and 5xx, no dependencies.
// Errors never include repository names, so public logs leak nothing.

export class GitHubError extends Error {
  constructor(status, method, path) {
    super(`GitHub API ${status}`);
    this.status = status;
    /** Full detail, for private logs only. */
    this.detail = `${method} ${path} -> ${status}`;
  }
}

export class GitHub {
  /** @param {{ token: string, baseUrl?: string, fetch?: typeof fetch }} opts */
  constructor({ token, baseUrl = 'https://api.github.com', fetch: f = globalThis.fetch }) {
    if (!token) throw new Error('A GitHub token is required.');
    this.token = token;
    this.baseUrl = baseUrl;
    this.fetch = f;
  }

  /** @returns {Promise<any>} */
  async request(method, path, body, { allow404 = false } = {}) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await this.fetch(this.baseUrl + path, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'polinrider-bot-guard',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 404 && allow404) return null;
      const limited = res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0');
      if (res.status >= 500 || limited) {
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new GitHubError(res.status, method, path);
      return res.status === 204 ? null : res.json();
    }
    throw new GitHubError('retry-exhausted', method, path);
  }

  get(path, opts) {
    return this.request('GET', path, undefined, opts);
  }

  /** Follows page numbers until a short page. */
  async all(path) {
    const out = [];
    for (let page = 1; ; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const rows = await this.get(`${path}${sep}per_page=100&page=${page}`);
      const list = Array.isArray(rows) ? rows : rows?.repositories ?? [];
      out.push(...list);
      if (list.length < 100) return out;
    }
  }

  /**
   * The whole commit as a .tar.gz (one request; GitHub redirects to its download
   * host with a short-lived link). Returns null when it is larger than maxBytes.
   */
  async archive(owner, repo, ref, { maxBytes = 200 * 1024 * 1024 } = {}) {
    const res = await this.fetch(`${this.baseUrl}/repos/${owner}/${repo}/tarball/${ref}`, {
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'polinrider-bot-guard',
      },
    });
    if (!res.ok) throw new GitHubError(res.status, 'GET', `/repos/${owner}/${repo}/tarball/${ref}`);
    if (Number(res.headers.get('content-length') ?? 0) > maxBytes) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > maxBytes ? null : buf;
  }

  /** File content at a ref, or null. */
  async file(owner, repo, path, ref) {
    const q = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    const f = await this.get(`/repos/${owner}/${repo}/contents/${path}${q}`, { allow404: true });
    if (!f || Array.isArray(f) || f.encoding !== 'base64') return null;
    return Buffer.from(f.content, 'base64').toString('utf8');
  }
}

export const refPath = (branch) => 'heads/' + branch.split('/').map(encodeURIComponent).join('/');
export const ZERO_SHA = '0000000000000000000000000000000000000000';
