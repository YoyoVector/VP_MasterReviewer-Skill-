import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

function codexCatalog({ send, finish }) {
  const models = [];
  const request = (cursor) => send({ id: 1, method: 'model/list', params: { limit: 50, includeHidden: false, ...(cursor && { cursor }) } });
  send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'reviewer_owl', title: 'Reviewer Owl', version: '1.0.0' } } });
  return (message) => {
    if (message.id === 0 && message.result) {
      send({ method: 'initialized' });
      request();
    }
    if (message.id !== 1) return;
    if (!Array.isArray(message.result?.data)) return finish([]);
    models.push(...message.result.data.filter((entry) => entry.model && !entry.hidden).map((entry) => ({
      model: entry.model,
      label: entry.displayName || entry.model,
      isDefault: entry.isDefault === true,
      defaultEffort: entry.defaultReasoningEffort,
      efforts: entry.supportedReasoningEfforts?.map((option) => option.reasoningEffort) ?? [],
    })));
    if (message.result.nextCursor) request(message.result.nextCursor);
    else finish(models);
  };
}

function claudeCatalog({ send, finish }) {
  send({ type: 'control_request', request_id: 'owl-models', request: { subtype: 'initialize', hooks: {}, agents: {} } });
  return (message) => {
    if (message.type !== 'control_response' || message.response?.request_id !== 'owl-models') return;
    const models = message.response.response?.models;
    if (!Array.isArray(models)) return finish([]);
    finish(models.filter((entry) => entry.value).map((entry) => ({
      model: entry.value === 'default' ? '' : entry.value,
      label: entry.displayName || entry.value,
      isDefault: entry.value === 'default',
      defaultModelLabel: entry.value === 'default' ? (entry.description?.split(' · ')[0] || entry.resolvedModel) : undefined,
      defaultEffort: entry.defaultEffortLevel ?? (entry.supportedEffortLevels?.includes('medium') ? 'medium' : undefined),
      applyDefaultEffort: !entry.defaultEffortLevel && entry.supportedEffortLevels?.includes('medium'),
      efforts: entry.supportedEffortLevels ?? [],
    })));
  };
}

export function loadModelCatalog(engine, binary, env) {
  const codex = engine === 'codex';
  // Initialize the catalog protocol only. No user turn or document enters this process.
  const args = codex
    ? ['-c', 'forced_login_method="chatgpt"', 'app-server', '--listen', 'stdio://']
    : ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--no-session-persistence', '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'];
  return new Promise((resolve) => {
    const child = spawn(binary, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let ended = false;
    const timer = setTimeout(() => finish([]), 10000);
    function finish(models) {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      child.stdin.end();
      if (child.exitCode === null) child.kill();
      resolve(models);
    }
    child.once('error', () => finish([]));
    child.once('close', () => finish([]));
    child.stdin.on('error', () => finish([]));
    const protocol = codex ? codexCatalog : claudeCatalog;
    const consume = protocol({ send: (message) => child.stdin.write(JSON.stringify(message) + '\n'), finish });
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (ended) return;
      try { consume(JSON.parse(line)); } catch { /* Ignore non-protocol output. */ }
    });
  });
}
