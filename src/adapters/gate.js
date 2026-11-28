#!/usr/bin/env node
// Build gate. Scans a checked-out folder before install or build; exits 1 when
// malware is found so the build stops before any of the code runs.
//   node src/adapters/gate.js [folder]
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Detector, MAX_BYTES, isInfected } from '../core/detect.js';

const SKIP = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'coverage', 'out', '.yarn', '.turbo', '.vercel']);
const CODE = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json']);

function* walk(dir, root) {
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry)) continue;
    const p = join(dir, entry);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) yield* walk(p, root);
    else if (st.isFile()) yield { rel: relative(root, p).split(sep).join('/'), abs: p, size: st.size };
  }
}

/** @returns {import('../core/detect.js').Finding[]} */
export function scanFolder(root, detector = new Detector()) {
  const findings = [];
  for (const f of walk(root, root)) {
    findings.push(...detector.inspectPath(f.rel));
    if ((detector.alwaysRead(f.rel) || CODE.has(extname(f.rel).toLowerCase())) && f.size <= MAX_BYTES)
      findings.push(...detector.inspectContent(f.rel, readFileSync(f.abs)));
  }
  return findings;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = process.argv[2] || process.env.INPUT_PATH || process.cwd();
  const detector = new Detector();
  const findings = scanFolder(root, detector);
  for (const f of findings)
    console.log(`${f.confidence.toUpperCase().padEnd(6)} ${f.path}: ${f.message} [${f.rule}]`);
  if (isInfected(findings)) {
    console.error(`\npolinrider-guard gate: malware found (rules ${detector.rules.version}). Build stopped.`);
    process.exit(1);
  }
  console.log(`polinrider-guard gate: clean (rules ${detector.rules.version}).`);
}
