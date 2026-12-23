import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAuth, equalSecret, secret } from './auth.mjs';
import { createAgentRuntime } from './agent.mjs';
import { evidenceSession, indexSources, selectedFiles, verifySources } from './evidence.mjs';
import { reviewInstructions, reviewSchema, writeReport } from './report.mjs';
import { Issue, readJson, run, saveJson } from './runtime.mjs';

const host = '127.0.0.1';
const defaultRoot = fileURLToPath(new URL('../', import.meta.url));
const idFormat = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const efforts = ['minimal', 'low', 'medium', 'high', 'xhigh'];
const allowed = new Map([['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']], ['/app.css', ['app.css', 'text/css']]]);

function bundled(root) {
  return { node: join(root, 'runtime', 'node', 'node.exe'), python: join(root, 'runtime', 'python', 'python.exe'),
    binary: join(root, 'runtime', 'codex', 'codex.exe'), renderer: join(root, 'payload', 'scripts', 'review.py'),
    script: join(root, 'src', 'local-pdf.py'), ocrScript: join(root, 'payload', 'scripts', 'privacy_ocr.ps1'),
    demoScript: join(root, 'payload', 'scripts', 'demo_review.py'),
    powershell: process.platform === 'win32' && process.env.SystemRoot
      ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : undefined };
}

export async function checkRuntime(root = defaultRoot) {
  const b = bundled(root);
  await Promise.all([b.node, b.python, b.binary, b.renderer, b.script, b.ocrScript].map((file) => access(file)))
    .catch(() => { throw new Issue('套件不完整。請從已打包的可攜版資料夾啟動。'); });
  const [node, python, codex] = await Promise.all([
    run(b.node, ['--version']),
    run(b.python, ['-I', '-B', '-c', 'import sys, pypdfium2, PIL; print(sys.version.split()[0]); print(PIL.__version__)']),
    run(b.binary, ['--version'], { env: { ...process.env, CODEX_HOME: join(root, 'data', 'codex') } }),
  ]);
  return { node: node.trim(), python: python.trim(), codex: codex.trim() };
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 48_000) throw new Issue('輸入太長。', 413);
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Invalid payload. */ }
  throw new Issue('無法讀取操作資料。');
}

export async function startPortable({ root = defaultRoot, dataDir = join(root, 'data'), port = 0, fetcher = fetch,
  executeAgent, openBrowser = false } = {}) {
  const b = bundled(root);
  const codexHome = join(dataDir, 'codex');
  const emptyCwd = join(dataDir, 'agent-workspace');
  const jobs = join(dataDir, 'reviews');
  const ledgerDir = join(dataDir, 'disclosure');
  await Promise.all([codexHome, emptyCwd, jobs, ledgerDir].map((directory) => mkdir(directory, { recursive: true })));
  await Promise.all([b.node, b.python, b.binary, b.renderer, b.script].map((file) => access(file)))
    .catch(() => { throw new Issue('套件不完整。請從已打包的可攜版資料夾啟動。'); });
  const timerModule = pathToFileURL(join(root, 'payload', 'scripts', 'codex-keep-alive.mjs'));
  const { createKeepAlive, defaultKeepAliveInterval, keepAliveIntervals, keepAlivePrompt } = await import(timerModule);
  const auth = await createAuth(join(dataDir, 'installation.json'), fetcher);
  const nativeAgent = createAgentRuntime();
  const turn = executeAgent ?? nativeAgent.run;
  const assets = new Map(await Promise.all([...allowed].map(async ([url, [file, kind]]) =>
    [url, { kind, content: await readFile(join(root, 'src', file)) }])));
  const directoryOf = (job) => join(jobs, job.id);
  const saved = join(dataDir, 'last-review.json');
  let current;
  const last = await readJson(saved, {});
  if (idFormat.test(last.id ?? '')) current = await readJson(join(jobs, last.id, 'job.json'), null);
  if (current?.stage === 'running') current = { ...current, stage: 'failed', detail: '上次程式關閉，審查已中斷。' };
  let active;
  let origin;
  let cookieName;
  const browserKey = secret();
  const reportOf = (job) => join(directoryOf(job), 'review.html');

  function persist(job) { return saveJson(join(directoryOf(job), 'job.json'), job); }

  function owner(job) {
    const account = auth.session();
    if (job.owner !== account.owner) throw new Issue('請使用開始這次審查時的 ChatGPT 帳號。', 403);
    return account;
  }

  function begin(kind, task) {
    if (active) throw new Issue('正在處理另一項操作。請等它完成或停止後再試。', 409);
    const controller = new AbortController();
    const promise = Promise.resolve().then(() => task(controller.signal)).finally(() => { active = undefined; });
    active = { kind, controller, promise };
    return promise;
  }

  const keepAlive = createKeepAlive({ onChange() {}, send: async (job, signal) => {
    if (active) await active.promise.catch(() => {});
    signal.throwIfAborted();
    if (current?.id !== job.id) throw new Issue('這次審查已結束續留。');
    return begin('keep-alive', async (stop) => {
      const account = owner(job);
      const result = await turn({ ...b, token: account.token, cwd: emptyCwd, codexHome, directory: directoryOf(job),
        threadId: job.threadId, model: job.model, effort: job.effort, prompt: keepAlivePrompt,
        developerInstructions: reviewInstructions, background: true,
        signal: AbortSignal.any([stop, signal]) });
      if (!result.usage) throw new Issue('本次未取得快取數據，已停止續留。');
      return result.usage;
    });
  } });
  if (current?.stage === 'complete' && current.threadId) keepAlive.attach(current, defaultKeepAliveInterval, false);

  function state() {
    keepAlive.contact();
    return { auth: auth.status(), active: active?.kind, intervals: keepAliveIntervals, defaultInterval: defaultKeepAliveInterval,
      keepAlive: keepAlive.status, job: current && {
        id: current.id, stage: current.stage, detail: current.detail, issueCount: current.issueCount,
        model: current.model, canResume: current.stage === 'complete' && Boolean(current.threadId), messages: current.messages || [],
      } };
  }

  async function review(job, keep, signal) {
    const directory = directoryOf(job);
    const local = { ...b, directory, ledgerDir, signal };
    try {
      const account = owner(job);
      await indexSources(job.sources, { ...local,
        onPage: (done, total) => { job.detail = `已在本機讀取 ${done} / ${total} 份 PDF。`; } });
      if (job.sources.filter(({ role }) => role === 'target').every(({ unreadable, pageCount }) => unreadable.length >= pageCount)) {
        throw new Issue('受審 PDF 缺少可讀文字，且本機 OCR 沒有取得資料。');
      }
      const evidence = await evidenceSession(job, local);
      job.detail = 'Codex 正在核對本機取證結果。';
      const result = await turn({ ...b, token: account.token, cwd: emptyCwd, codexHome, directory, model: job.model,
        effort: job.effort, signal, evidence, developerInstructions: reviewInstructions, schema: reviewSchema,
        prompt: '開始審查這批文件。先用 owl_inventory 列出範圍，再依需要查找短證據。',
        onThread: async (id) => { job.threadId = id; await persist(job); },
        onProgress: (message) => { job.detail = message; } });
      await verifySources(job.sources, signal);
      job.detail = '正在本機驗證及產生 HTML 報告。';
      const output = await writeReport(result.text, job, evidence, local);
      job.issueCount = output.issueCount;
      job.stage = 'complete';
      job.detail = `審查完成，已產生 ${output.issueCount} 則報告紀錄。`;
      await persist(job);
      keepAlive.attach(job, keep.interval, keep.enabled);
    } catch (error) {
      job.stage = signal.aborted ? 'stopped' : 'failed';
      job.detail = signal.aborted ? '審查已停止。' : error instanceof Issue ? error.message : '本機審查或報告驗證未完成。';
      await persist(job);
    }
  }

  function completed(input) {
    if (!current || current.id !== input.id || current.stage !== 'complete') throw new Issue('目前沒有可用的已完成報告。', 404);
    return current;
  }

  function windows(action, value) {
    if (!b.powershell) throw new Issue('此操作需要 Windows。');
    return run(b.powershell, ['-NoProfile', '-STA', '-File', join(root, 'src', 'windows.ps1'), '-Action', action, '-Value', value], { timeout: 300_000 });
  }

  function send(res, status, content, kind = 'application/json', headers = {}) {
    res.writeHead(status, {
      'Content-Type': `${kind}; charset=utf-8`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      ...headers,
    });
    res.end(content);
  }
  const json = (res, value, status = 200) => send(res, status, JSON.stringify(value));

  async function route(req, res) {
    const url = new URL(req.url, origin);
    if (req.headers.host !== new URL(origin).host || url.origin !== origin) throw new Issue('僅接受本機連線。', 403);
    const resource = assets.get(url.pathname);
    if (req.method === 'GET' && resource) {
      const cookie = url.pathname === '/' ? { 'Set-Cookie': `${cookieName}=${browserKey}; Path=/; HttpOnly; SameSite=Lax` } : {};
      return send(res, 200, resource.content, resource.kind, cookie);
    }
    if (req.method === 'GET' && url.pathname === '/favicon.ico') return send(res, 204, '', 'text/plain');
    const prefix = `${cookieName}=`;
    const cookie = req.headers.cookie?.split(/;\s*/u).find((value) => value.startsWith(prefix));
    if (!equalSecret(cookie?.slice(prefix.length), browserKey) || (req.method === 'POST' && req.headers.origin !== origin)) {
      throw new Issue('請從 Reviewer Owl 本機操作頁面送出。', 403);
    }
    if (req.method === 'GET') {
      if (url.pathname === '/auth/callback') {
        await auth.finish(origin, url.searchParams);
        return send(res, 303, '', 'text/plain', { Location: '/' });
      }
      if (url.pathname === '/api/state') return json(res, state());
      if (url.pathname === '/api/models') return json(res, { models: await auth.models() });
      if (url.pathname === '/api/report') {
        const job = completed({ id: url.searchParams.get('id') });
        const report = await readFile(reportOf(job));
        return send(res, 200, report, 'text/html', { 'Content-Disposition': `attachment; filename="Reviewer-Owl-${job.id}.html"` });
      }
      throw new Issue('找不到這個頁面。', 404);
    }
    if (req.method !== 'POST') throw new Issue('不支援這種操作。', 405);
    const input = await body(req);
    if (url.pathname === '/api/login') {
      if (active) throw new Issue('請等目前的操作完成。', 409);
      return json(res, { url: auth.start(origin) });
    }
    if (url.pathname === '/api/logout') {
      if (active) throw new Issue('請等目前的操作完成。', 409);
      await keepAlive.stop();
      nativeAgent.close();
      auth.disconnect();
      return json(res, state());
    }
    if (url.pathname === '/api/select') {
      const title = input.role === 'reference' ? '選取參考 PDF' : '選取受審 PDF';
      return json(res, { files: JSON.parse(await windows('select', title)) });
    }
    if (url.pathname === '/api/demo') {
      const folder = join(dataDir, 'demos', randomUUID());
      await mkdir(folder, { recursive: true });
      const code = 'import os, runpy, sys; sys.path.insert(0, os.path.dirname(sys.argv[1])); runpy.run_path(sys.argv[1], run_name="__main__")';
      await run(b.python, ['-I', '-B', '-c', code, b.demoScript], { cwd: folder });
      const { targets, references } = await readJson(join(folder, 'request.json'));
      return json(res, { targets, references });
    }
    if (url.pathname === '/api/review') {
      if (active) throw new Issue('請等目前的操作完成或先停止。', 409);
      const account = auth.session();
      const models = await auth.models();
      if (!models.some(({ id }) => id === input.model)) throw new Issue('請選擇這個帳號可用的模型。');
      const sources = await selectedFiles(input.targets, input.references);
      const keep = { enabled: input.keepAlive === true, interval: keepAliveIntervals.includes(input.interval)
        ? input.interval : defaultKeepAliveInterval };
      const job = { id: randomUUID(), owner: account.owner, sources, model: input.model,
        effort: efforts.includes(input.effort) ? input.effort : '', stage: 'running', detail: '正在準備本機文件。', messages: [] };
      await keepAlive.clear();
      const promise = begin('review', async (signal) => {
        current = job;
        await persist(job);
        await saveJson(saved, { id: job.id });
        return review(job, keep, signal);
      });
      promise.catch(() => { if (current === job) { job.stage = 'failed'; job.detail = '無法寫入本機審查資料夾。'; } });
      return json(res, { started: true }, 202);
    }
    if (url.pathname === '/api/stop') {
      if (active?.kind !== 'keep-alive') active?.controller.abort();
      return json(res, state());
    }
    if (url.pathname === '/api/follow-up') {
      const job = completed(input);
      const question = typeof input.question === 'string' ? input.question.trim() : '';
      if (!question || question.length > 1600) throw new Issue('請輸入 1 到 1,600 個字元的問題。');
      const account = owner(job);
      return json(res, await begin('follow-up', async (signal) => {
        const local = { ...b, directory: directoryOf(job), ledgerDir, signal };
        // A moved source may prevent new evidence, but users can still ask about existing findings.
        const verified = await verifySources(job.sources, signal).then(() => true, () => false);
        const evidence = verified ? await evidenceSession(job, local) : undefined;
        const result = await turn({ ...b, token: account.token, cwd: emptyCwd, codexHome, directory: local.directory,
          model: job.model, effort: job.effort, threadId: job.threadId, prompt: question, evidence, signal,
          developerInstructions: reviewInstructions });
        job.messages.push({ question, answer: result.text });
        await persist(job);
        return { answer: result.text, sourceAvailable: verified, restored: result.restored, usage: result.usage };
      }));
    }
    if (url.pathname === '/api/start-keep-alive') {
      const job = completed(input);
      owner(job);
      if (input.consent !== true || !keepAliveIntervals.includes(input.interval)) throw new Issue('請確認排程間隔與訂閱額度使用。');
      keepAlive.start(input.interval);
      return json(res, state());
    }
    if (url.pathname === '/api/stop-keep-alive') { await keepAlive.stop(); return json(res, state()); }
    if (url.pathname === '/api/open-report') {
      const job = completed(input);
      if (!(await stat(reportOf(job)).catch(() => null))?.isFile()) throw new Issue('找不到本機 HTML 報告。', 404);
      await windows('open', reportOf(job));
      return json(res, { opened: true });
    }
    throw new Issue('找不到這個操作。', 404);
  }

  const server = createServer((req, res) => route(req, res).catch((error) => {
    if (!res.headersSent) json(res, { error: error instanceof Issue ? error.message
      : error?.name === 'AbortError' ? '操作已停止。' : '本機操作未完成。請確認資料夾可寫入及網路可連線。' },
    error instanceof Issue ? error.status : 502);
  }));
  await new Promise((done, reject) => { server.once('error', reject); server.listen(port, host, done); });
  origin = `http://${host}:${server.address().port}`;
  cookieName = `owl_portable_${server.address().port}`;
  if (openBrowser && process.platform === 'win32') {
    try {
      const child = spawn(join(process.env.SystemRoot, 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', `${origin}/`], { stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } catch { /* The terminal still prints the local URL. */ }
  }
  return { origin, async close() {
    active?.controller.abort();
    await keepAlive.stop();
    await active?.promise.catch(() => {});
    nativeAgent.close();
    await new Promise((done) => server.close(done));
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const main = process.argv.includes('--check-runtime') ? checkRuntime().then((versions) => console.log(JSON.stringify(versions)))
    : startPortable({ openBrowser: process.argv.includes('--open') }).then(({ origin }) => {
      console.log(`Reviewer Owl Portable: ${origin}/`);
      console.log('Keep this window open while reviewing. Press Ctrl+C to exit.');
    });
  main.catch((error) => { console.error(error.message); process.exitCode = 1; });
}
