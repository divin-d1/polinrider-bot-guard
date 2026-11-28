// Loads the rule files in rules/ and compiles them once.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RULES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'rules');
const b64 = (s) => Buffer.from(s, 'base64').toString('utf8');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @typedef {object} CompiledRules
 * @property {string} version
 * @property {{ id: string, re: RegExp }[]} signatures  code patterns
 * @property {{ id: string, re: RegExp }[]} domains     command servers
 * @property {Map<string, string>} fileNames            file name -> rule id
 * @property {Set<string>} fakeFontExtensions
 * @property {Set<string>} npmPackages
 */

/** @param {string} [dir] @returns {CompiledRules} */
export function loadRules(dir = RULES_DIR) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  const out = {
    version: '',
    signatures: [],
    domains: [],
    fileNames: new Map(),
    fakeFontExtensions: new Set(),
    npmPackages: new Set(),
  };
  for (const file of files) {
    const r = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    if (r.version) out.version = out.version ? `${out.version}+${r.version}` : r.version;
    for (const s of r.signatures ?? []) out.signatures.push({ id: s.id, re: new RegExp(esc(b64(s.b64))) });
    for (const s of r.signatureRegexes ?? []) out.signatures.push({ id: s.id, re: new RegExp(b64(s.b64)) });
    for (const d of r.domains ?? []) out.domains.push({ id: d.id, re: new RegExp(esc(b64(d.b64)), 'i') });
    for (const f of r.fileNames ?? []) out.fileNames.set(f.name, f.id);
    for (const e of r.fakeFontExtensions ?? []) out.fakeFontExtensions.add(e.toLowerCase());
    for (const p of r.packages?.npm ?? []) out.npmPackages.add(b64(p));
    for (const p of r.npm ?? []) out.npmPackages.add(p); // generated list, plain names
  }
  return out;
}
