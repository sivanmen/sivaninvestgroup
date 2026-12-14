// Private storage outside the web root. Files are write-once (O_EXCL) and read-only after write.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PRIVATE_DIR, ROOT, cfg } from '../config.ts';
import { sha256 } from './crypto.ts';

export const STORE = path.join(PRIVATE_DIR, 'store');
fs.mkdirSync(STORE, { recursive: true, mode: 0o700 });

function safeJoin(rel: string) {
  const p = path.resolve(STORE, rel);
  if (!p.startsWith(STORE + path.sep)) throw new Error('path escape');
  return p;
}

export function writeOnce(rel: string, data: Buffer) {
  const p = safeJoin(rel);
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  fs.writeFileSync(p, data, { flag: 'wx', mode: 0o400 }); // fails if it exists: immutable
  return { path: rel, sha256: sha256(data), size: data.length };
}
export function writeScratch(rel: string, data: Buffer) {
  const p = safeJoin(rel);
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  fs.writeFileSync(p, data, { mode: 0o600 });
  return p;
}
export const abs = (rel: string) => safeJoin(rel);
export const readFile = (rel: string) => fs.readFileSync(safeJoin(rel));

// ---- signing assets (stamp + signature), kept apart with narrow permissions -------------
export function assetPaths() {
  const dir = path.join(PRIVATE_DIR, 'assets');
  return { stamp: path.join(dir, 'stamp.webp'), signature: path.join(dir, 'signature.webp'), mockInvestor: path.join(dir, 'mock-investor-signature.png') };
}
export function assetsHash() {
  const a = assetPaths();
  return sha256(fs.readFileSync(a.stamp).toString('hex') + ':' + fs.readFileSync(a.signature).toString('hex'));
}
/** Real assets must be registered by hash in Config (signing_assets_sha256). Demo assets never qualify. */
export function assetsAreReal(registered: string | undefined) {
  try { return !!registered && registered === assetsHash(); } catch { return false; }
}

// ---- python renderer bridge ---------------------------------------------------------------------
export function runPython(job: any): Promise<any> {
  return new Promise((resolve, reject) => {
    const p = spawn(cfg.python, ['-I', path.join(ROOT, 'pdf', 'render.py')], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      try { resolve(JSON.parse(out)); } catch { reject(new Error(`renderer failed (${code}): ${err.slice(0, 500)}`)); }
    });
    p.stdin.end(JSON.stringify(job));
  });
}
