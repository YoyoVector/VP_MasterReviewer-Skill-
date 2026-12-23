import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname, delimiter, join } from 'node:path';
import { appName, api } from './auth.mjs';
import { Issue, readJson, saveJson } from './runtime.mjs';
import { tools } from './evidence.mjs';

const provider = 'openai_chatgpt_plan';

export function agentArgs(endpoint = api) {
  const config = {
    model_provider: provider,
    [`model_providers.${provider}.name`]: 'ChatGPT plan',
    [`model_providers.${provider}.base_url`]: endpoint,
    [`model_providers.${provider}.env_key`]: 'ACCESS_TOKEN',
    [`model_providers.${provider}.wire_api`]: 'responses',
    [`model_providers.${provider}.requires_openai_auth`]: false,
    [`model_providers.${provider}.supports_websockets`]: false,
    web_search: 'disabled', project_doc_max_bytes: 0, 'analytics.enabled': false, 'windows.sandbox': 'unelevated',
  };
  return ['app-server', '--listen', 'stdio://',
    ...Object.entries(config).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]),
    '-c', 'mcp_servers={}', ...['shell_tool', 'unified_exec', 'apps', 'hooks', 'multi_agent'].flatMap((name) => ['--disable', name])];
}

function environment({ binary, python, codexHome, token }) {
  const env = {};
  for (const name of ['SystemRoot', 'windir', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA',
    'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  env.PATH = [dirname(binary), dirname(python), process.env.SystemRoot && join(process.env.SystemRoot, 'System32')]
    .filter(Boolean).join(delimiter);
  env.CODEX_HOME = codexHome;
  env.ACCESS_TOKEN = token;
  return env;
}

function turnError(error) {
  const detail = `${error?.message ?? ''} ${JSON.stringify(error?.codexErrorInfo ?? '')}`;
  if (/usage.?limit|rate.?limit|quota/iu.test(detail)) return new Issue('目前訂閱用量達限，請稍後再試。', 429);
  if (/unauthoriz|token.?expir|401/iu.test(detail)) return new Issue('ChatGPT 授權已失效，請重新登入。', 401);
  return new Issue('套件內的 Codex 沒有完成這輪審查或提問。', 502);
}

function nativeClient(options) {
  const { binary, cwd, endpoint } = options;
  const child = spawn(binary, agentArgs(endpoint), { cwd, env: environment(options), windowsHide: true, stdio: 'pipe' });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  child.stdin.on('error', () => {});
  child.stderr.resume();
  const waiting = new Map();
  let sequence = 0;
  let closed = false;
  let nativeId;
  let round;

  function close(error = new Issue('本機 Codex 連線已關閉。', 502)) {
    if (closed) return;
    closed = true;
    for (const pending of waiting.values()) pending.reject(error);
    waiting.clear();
    round?.reject(error);
    lines.close();
    child.stdin.end();
    child.kill();
  }

  const send = (value) => { if (!closed) child.stdin.write(`${JSON.stringify(value)}\n`); };
  function request(method, params) {
    if (closed) return Promise.reject(new Issue('本機 Codex 已中斷。', 502));
    const id = ++sequence;
    return new Promise((resolve, reject) => { waiting.set(id, { method, resolve, reject }); send({ id, method, params }); });
  }

  async function tool(params) {
    const active = round;
    if (!active?.evidence || params?.threadId !== nativeId || (active.id && params.turnId !== active.id)) {
      return { error: '本輪未允許文件取證。' };
    }
    const result = params.tool === 'owl_inventory' ? active.evidence.inventory()
      : params.tool === 'owl_find_evidence' ? await active.evidence.search(params.arguments) : { error: '沒有此取證工具。' };
    active.onProgress?.('正在核對本機證據');
    return result;
  }

  function onEvent(method, params) {
    const active = round;
    if (!active || params?.threadId !== nativeId) return;
    if (method === 'turn/started') active.id = params.turn?.id;
    if (params.turnId && active.id && params.turnId !== active.id) return;
    if (method === 'item/agentMessage/delta') {
      active.messages.set(params.itemId, { text: (active.messages.get(params.itemId)?.text ?? '') + params.delta });
    }
    if (method === 'item/completed' && params.item?.type === 'agentMessage') {
      active.messages.set(params.item.id, { text: params.item.text, phase: params.item.phase });
    }
    if (method === 'thread/tokenUsage/updated') {
      const last = params.tokenUsage?.last;
      if (Number.isFinite(last?.inputTokens) && Number.isFinite(last?.cachedInputTokens)) {
        active.usage = { input: last.inputTokens, cached: last.cachedInputTokens };
      }
    }
    if (method === 'turn/completed' && params.turn?.id === active.id) {
      if (params.turn.status !== 'completed') { active.reject(turnError(params.turn.error)); return; }
      const replies = [...active.messages.values()].filter(({ text }) => typeof text === 'string' && text.trim());
      const last = replies.findLast(({ phase }) => phase === 'final_answer') ?? replies.at(-1);
      if (!last) active.reject(new Issue('本機 Codex 完成這輪請求，但沒有回傳文字。', 502));
      else active.resolve({ text: last.text.trim(), usage: active.usage });
    }
  }

  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id !== undefined && message.method) {
      if (message.method !== 'item/tool/call') {
        send({ id: message.id, error: { code: -32601, message: 'Only bounded local evidence tools are allowed.' } });
        return;
      }
      const answer = (result) => send({ id: message.id, result: {
        success: !result.error, contentItems: [{ type: 'inputText', text: JSON.stringify(result) }],
      } });
      tool(message.params).then(answer).catch(() => answer({ error: '本機取證未完成。' }));
    } else if (message.id !== undefined && waiting.has(message.id)) {
      const pending = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) pending.reject(new Issue(`Codex 未接受 ${pending.method}（${message.error.code ?? 'RPC'}）。`, 502));
      else pending.resolve(message.result);
    } else onEvent(message.method, message.params);
  });
  child.once('error', (error) => close(new Issue(`無法啟動套件內的 Codex（${error.code ?? 'process'}）。`, 502)));
  child.once('close', () => close());

  return {
    get id() { return nativeId; },
    get closed() { return closed; },
    close,
    async start({ model, developerInstructions, signal }) {
      const interrupted = () => close(signal.reason);
      signal.addEventListener('abort', interrupted, { once: true });
      try {
        signal.throwIfAborted();
        await request('initialize', { clientInfo: { name: appName, title: 'Reviewer Owl Portable', version: '0.1.0' },
          capabilities: { experimentalApi: true } });
        send({ method: 'initialized' });
        const started = await request('thread/start', { cwd, model, approvalPolicy: 'never', sandbox: 'read-only',
          baseInstructions: 'You are Reviewer Owl. Review documents only through the supplied bounded tools.',
          developerInstructions, dynamicTools: tools, isolatedDynamicTools: true, environments: [], ephemeral: true });
        if (!started?.isolatedDynamicTools || typeof started.thread?.id !== 'string') {
          throw new Issue('Codex 未確認受限取證模式。已停止，請使用套件所附版本。', 502);
        }
        nativeId = started.thread.id;
      } finally { signal.removeEventListener('abort', interrupted); }
    },
    async turn({ model, effort, prompt, schema, evidence, signal, onProgress }) {
      signal.throwIfAborted();
      const interrupted = () => close(signal.reason);
      signal.addEventListener('abort', interrupted, { once: true });
      let resolve;
      let reject;
      const done = new Promise((ok, no) => { resolve = ok; reject = no; });
      done.catch(() => {});
      round = { evidence, onProgress, resolve, reject, messages: new Map() };
      try {
        const started = await request('turn/start', { threadId: nativeId, model, effort: effort || null,
          approvalPolicy: 'never', environments: [], sandboxPolicy: { type: 'readOnly', networkAccess: false },
          input: [{ type: 'text', text: prompt, text_elements: [] }], ...(schema ? { outputSchema: schema } : {}) });
        round.id ??= started?.turn?.id;
        return await done;
      } finally {
        round = undefined;
        signal.removeEventListener('abort', interrupted);
      }
    },
  };
}

function recovery(history, prompt) {
  const previous = history.turns.slice(-10).map(({ question, answer }) =>
    `使用者問：${question.slice(0, 1600)}\n上一輪回覆：${answer.slice(0, 2000)}`).join('\n');
  return [
    '本機程式重建了同一份審查的對話。以下是已完成的報告摘要與問答，請沿用這些結果。',
    history.review.slice(0, 16_000), previous, `這輪問題：${prompt}`,
  ].filter(Boolean).join('\n\n');
}

export function createAgentRuntime() {
  let live;
  const close = () => { live?.client.close(); live = undefined; };

  return {
    close,
    async run(options) {
      const { threadId, directory, token, model, developerInstructions, schema, prompt, background, onThread } = options;
      const alarm = AbortSignal.timeout(schema ? 480_000 : 120_000);
      const signal = options.signal ? AbortSignal.any([options.signal, alarm]) : alarm;
      const file = join(directory, 'conversation.json');
      const recorded = threadId ? await readJson(file, null) : null;
      if (threadId && recorded?.id !== threadId) throw new Issue('找不到這次審查的本機續問紀錄。', 404);
      const reconnect = !threadId || !live || live.id !== threadId || live.token !== token || live.model !== model || live.client.closed;
      let question = prompt;
      try {
        if (reconnect) {
          close();
          const client = nativeClient(options);
          live = { client, id: threadId, token, model };
          await client.start({ model, developerInstructions, signal });
          live.id ??= client.id;
          if (recorded) question = recovery(recorded, question);
        }
        const current = live;
        await onThread?.(current.id);
        const result = await current.client.turn({ ...options, signal, prompt: question });
        if (!recorded) await saveJson(file, { id: current.id, review: result.text.slice(0, 40_000), turns: [] });
        else if (!background) {
          recorded.turns.push({ question: prompt.slice(0, 1600), answer: result.text.slice(0, 12_000) });
          await saveJson(file, recorded);
        }
        return { ...result, threadId: current.id, restored: Boolean(recorded && reconnect) };
      } catch (error) { close(); throw error; }
    },
  };
}
