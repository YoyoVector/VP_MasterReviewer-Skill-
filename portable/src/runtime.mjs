import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export class Issue extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

export async function saveJson(file, value) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, file);
  } finally { await unlink(temporary).catch(() => {}); }
}

export function run(executable, args, { signal, cwd, env, input, timeout = 120_000 } = {}) {
  const deadline = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, signal: deadline, windowsHide: true, stdio: 'pipe' });
    const output = [];
    const errors = [];
    let size = 0;
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size <= 24 * 1024 * 1024) output.push(chunk);
      else child.kill();
    });
    child.stderr.on('data', (chunk) => { if (errors.length < 8) errors.push(chunk); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(Buffer.concat(output).toString('utf8').replace(/^\uFEFF/u, ''));
      else reject(new Error(Buffer.concat(errors).toString('utf8').trim().slice(-1500) || `Process exited (${code ?? 'interrupted'})`));
    });
  });
}
