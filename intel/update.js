#!/usr/bin/env node
// Daily intelligence update. Pulls GitHub's reviewed malware advisories for npm
// and writes the package names to rules/packages.json. Package names are
// low-risk to add automatically (a wrong entry only flags that package).
// Code patterns are never added automatically: they go through pull requests
// in rules/polinrider.json, because a poisoned feed could otherwise make every
// installation reset branches.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'rules', 'packages.json');
const MAX_PAGES = 400;

/** Extracts npm package names from GitHub advisory objects. */
export function packageNames(advisories) {
  const names = new Set();
  for (const a of advisories)
    for (const v of a.vulnerabilities ?? [])
      if (v.package?.ecosystem === 'npm' && typeof v.package.name === 'string' && /^(@[\w.-]+\/)?[\w.-]+$/.test(v.package.name))
        names.add(v.package.name);
  return names;
}

/** Reads the cursor for the next page from a Link header. */
export function nextUrl(link) {
  const m = /<([^>]+)>;\s*rel="next"/.exec(link ?? '');
  return m ? m[1] : null;
}

async function fetchAll(token, f = fetch) {
  const all = new Set();
  let url = 'https://api.github.com/advisories?type=malware&ecosystem=npm&per_page=100';
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const res = await f(url, {
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'polinrider-bot-guard-intel',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) throw new Error(`advisories request failed: ${res.status}`);
    for (const n of packageNames(await res.json())) all.add(n);
    url = nextUrl(res.headers.get('link'));
  }
  return all;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const current = JSON.parse(readFileSync(OUT, 'utf8'));
  const names = await fetchAll(process.env.GITHUB_TOKEN);
  if (names.size === 0) {
    console.error('No packages returned; keeping the current list.');
    process.exit(1);
  }
  const merged = [...new Set([...(current.npm ?? []), ...names])].sort();
  const added = merged.length - (current.npm ?? []).length;
  if (added === 0) {
    console.log('No new malicious packages.');
    process.exit(0);
  }
  writeFileSync(OUT, JSON.stringify({ ...current, updatedAt: new Date().toISOString().slice(0, 10), npm: merged }, null, 2) + '\n');
  console.log(`Added ${added} packages (${merged.length} total).`);
}
