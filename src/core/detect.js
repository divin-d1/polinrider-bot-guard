// Detection engine. Two kinds of checks:
//  - signatures from rules/ (known PolinRider strings, domains, files, packages)
//  - heuristics in code that catch new variants without a known sample
// Every finding has a confidence: "high" (a signature or a certain trick) or
// "medium" (suspicious, may be legitimate). Policy decides what to do with each.
import { basename, extname } from 'node:path';
import { loadRules } from './rules.js';

/**
 * @typedef {object} Finding
 * @property {string} path
 * @property {string} rule      rule id, e.g. PR-SIG-001 or H-SCRIPT-PREFIX
 * @property {string} message   plain explanation for the report
 * @property {'high'|'medium'|'info'} confidence
 */

const FONT_MAGIC = {
  '.woff2': ['wOF2'],
  '.woff': ['wOFF'],
  '.ttf': ['\0\x01\0\0', 'true', 'ttcf'],
  '.otf': ['OTTO'],
};
const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json']);
const SCRIPT_EXT = new Set(['.bat', '.cmd', '.ps1', '.vbs']);
const CHAIN_RE = /api\.trongrid\.io|fullnode\.mainnet\.aptoslabs\.com|bsc-dataseed\.binance\.org|bsc-rpc\.publicnode\.com/;
const C2_PATH_RE = /\.vercel\.app\/settings\/(mac|linux|win)/;
// EtherHiding loaders fetch their payload from a blockchain transaction, decode
// it from hex and run it. Patterns are base64 so this file does not match itself.
const b64re = (s) => new RegExp(Buffer.from(s, 'base64').toString('utf8'));
const CHAIN_READ_RE = b64re('ZXRoX2dldFRyYW5zYWN0aW9uQnlIYXNofGdldEFkZHJlc3NUcmFuc2FjdGlvbnN8ZXRoX2dldFN0b3JhZ2VBdHxnZXRUcmFuc2FjdGlvbkluZm9CeUlkfGV0aF9jYWxsXGI=');
const HEX_DECODE_RE = b64re('ZnJvbWhleFxzKlwofEJ1ZmZlclwuZnJvbVwoW14pXSpbJ1wiXWhleFsnXCJdfGhleFRvU3RyaW5nfGhleFRvVXRmOHx0b1V0ZjhTdHJpbmc=');
const RUN_CODE_RE = b64re('XGJzdWJwcm9jZXNzXGJ8Y2hpbGRfcHJvY2Vzc3xcYmV2YWxccypcKHxuZXdccytGdW5jdGlvblxzKlwofFxiZXhlY1xzKlwofG9zXC5zeXN0ZW1ccypcKHxcYnNwYXduKFN5bmMpP1xzKlwofGV4ZWNTeW5jXHMqXCg=');
/** Files that can run code: JavaScript/TypeScript, Python, shell, and extension-less launchers like `init`. */
const RUNNABLE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '']);

export const MAX_BYTES = 4 * 1024 * 1024;

export const isConfig = (name) =>
  /\.config\.(c|m)?(j|t)s$/.test(name) || ['app.js', 'App.js', 'index.js', 'truffle.js', 'api.js'].includes(name);

export class Detector {
  /** @param {import('./rules.js').CompiledRules} [rules] */
  constructor(rules = loadRules()) {
    this.rules = rules;
  }

  /** Checks that need only the file path. @returns {Finding[]} */
  inspectPath(path) {
    const name = basename(path);
    const ext = extname(name).toLowerCase();
    const out = [];
    const id = this.rules.fileNames.get(name);
    if (id) out.push({ path, rule: id, message: `Malware file name "${name}".`, confidence: 'high' });
    if (this.rules.fakeFontExtensions.has(ext))
      out.push({ path, rule: 'H-FAKE-FONT-EXT', message: 'Fake font file (hides code).', confidence: 'high' });
    if (SCRIPT_EXT.has(ext))
      out.push({ path, rule: 'H-WIN-SCRIPT', message: 'Windows script file. Check it is expected.', confidence: 'info' });
    return out;
  }

  /** Whether a file must be read even when the push did not change it. */
  alwaysRead(path) {
    const name = basename(path);
    const ext = extname(name).toLowerCase();
    return (
      name === 'package.json' ||
      name === '.gitignore' ||
      isConfig(name) ||
      /(^|\/)\.vscode\//.test(path) ||
      ext in FONT_MAGIC
    );
  }

  /** Whether one line of code carries a known PolinRider marker, command server or loader. */
  maliciousLine(line) {
    return (
      this.rules.signatures.some((s) => s.re.test(line)) ||
      this.rules.domains.some((d) => d.re.test(line)) ||
      C2_PATH_RE.test(line) ||
      CHAIN_RE.test(line)
    );
  }

  /** Content checks. @param {string} path @param {Buffer} buf @returns {Finding[]} */
  inspectContent(path, buf) {
    const name = basename(path);
    const ext = extname(name).toLowerCase();
    const out = [];
    const hit = (rule, message, confidence = 'high') => out.push({ path, rule, message, confidence });

    if (ext in FONT_MAGIC) {
      if (!FONT_MAGIC[ext].includes(buf.subarray(0, 4).toString('latin1')))
        hit('H-FAKE-FONT', 'Font file is not a real font (hidden code).');
      return out;
    }
    if (buf.length > MAX_BYTES || buf.includes(0)) return out;
    const text = buf.toString('utf8');
    const docs = ext === '.md' || ext === '.txt';

    if (!docs) {
      // Strict for everyone: a known string in any non-document file is malware.
      // Security tools that list these strings are the one known false alarm;
      // their owners skip them with ignorePaths, so detection stays as strong as possible.
      const hint = ' If this file is your own security tool listing indicators, add it to ignorePaths.';
      for (const s of this.rules.signatures) if (s.re.test(text)) hit(s.id, 'Known PolinRider code.' + hint);
      for (const d of this.rules.domains) if (d.re.test(text)) hit(d.id, 'Known PolinRider command server address.' + hint);
      if (C2_PATH_RE.test(text)) hit('H-C2-PATH', 'Downloads a script from a PolinRider-style address.' + hint);
    }

    if (name === '.gitignore') {
      const lines = text.split(/\r?\n/).map((l) => l.trim());
      if (lines.some((l) => [...this.rules.fileNames.keys()].some((n) => n.endsWith('.bat') && (l === n || l === `/${n}`))))
        hit('H-GITIGNORE-HIDE', '.gitignore hides the malware push script.');
      if (!lines.some((l) => /^\/?\.env(\*|\.\*)?$/.test(l)))
        hit('H-GITIGNORE-ENV', '.gitignore does not ignore .env files (secrets could be committed).', 'info');
      return out;
    }

    if (/(^|\/)\.vscode\/tasks\.json$/.test(path) && /"runOn"\s*:\s*"folderOpen"/.test(text))
      hit('H-VSCODE-AUTORUN', 'VS Code task runs by itself when the folder is opened.');

    if (name === 'package.json') {
      let pkg;
      try {
        pkg = JSON.parse(text);
      } catch {
        return out;
      }
      for (const [key, value] of Object.entries(pkg.scripts ?? {})) {
        if (typeof value !== 'string') continue;
        const m = value.match(/(?:^|&&|;|\|\|)\s*node\s+(?:\.\/)?([\w.-]+)\s*&&/);
        if (m && !m[1].includes('/'))
          hit('H-SCRIPT-PREFIX', `Script "${key}" runs root file "${m[1]}" before the real command.`);
        if (/curl\s[^\n]*\|\s*(sh|bash)\b|iwr\s[^\n]*\|\s*iex\b/i.test(value))
          hit('H-SCRIPT-DOWNLOAD', `Script "${key}" downloads and runs code.`);
      }
      const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
      for (const p of Object.keys(deps)) if (this.rules.npmPackages.has(p)) hit('PKG-MALWARE', `Known malicious package "${p}".`);
      return out;
    }

    if (
      RUNNABLE_EXT.has(ext) &&
      CHAIN_READ_RE.test(text) &&
      HEX_DECODE_RE.test(text) &&
      RUN_CODE_RE.test(text)
    )
      hit('H-CHAIN-LOADER', 'Runs code fetched from a blockchain transaction (EtherHiding loader).');

    const code = CODE_EXT.has(ext) && !/\.min\.js$/.test(name) && name !== 'package-lock.json';
    if (code) {
      if (/[ \t]{100,}\S/.test(text)) hit('H-WHITESPACE-HIDE', 'Code hidden after a long run of spaces or tabs.');
      if (isConfig(name)) {
        if (text.split(/\r?\n/).some((l) => l.length > 700))
          hit('H-CONFIG-LONG-LINE', 'Config file has a very long line (packed code).', 'medium');
        if (CHAIN_RE.test(text)) hit('H-CONFIG-CHAIN', 'Config file talks to a blockchain node (payload loader).');
      }
    }
    return out;
  }
}

/** @param {Finding[]} findings */
export const isInfected = (findings) => findings.some((f) => f.confidence === 'high');
/** @param {Finding[]} findings */
export const isSuspicious = (findings) => findings.some((f) => f.confidence !== 'info');
