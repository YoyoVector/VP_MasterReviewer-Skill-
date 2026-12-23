import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.argv[2]) throw new Error('Pass the independently staged portable directory.');
const root = resolve(process.argv[2]);
const { createAgentRuntime } = await import(pathToFileURL(join(root, 'src', 'agent.mjs')));
const cwd = join(root, 'native-agent-test', 'workspace');
const codexHome = join(root, 'native-agent-test', 'codex');
const directory = join(root, 'native-agent-test', 'review');
await Promise.all([cwd, codexHome, directory].map((path) => mkdir(path, { recursive: true })));
const runtime = createAgentRuntime();
const seen = [];
const failures = [];
const model = 'gpt-6.1-sol';
let usedTool = 0;

function event(res, type, data) { res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`); }

const server = createServer(async (req, res) => {
  if (req.url.startsWith('/v1/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ slug: model, visibility: 'list', display_name: 'Fixture' }] }));
    return;
  }
  if (req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    seen.push(body);
    assert.equal(req.headers.authorization, 'Bearer synthetic-native-token');
    assert.equal(body.model, model);
    assert.equal(body.store, false);
    const tools = JSON.stringify([...(body.tools ?? []), ...(body.input ?? [])
      .filter((item) => item.type === 'additional_tools').flatMap((item) => item.tools ?? [])]);
    assert.ok(!/"(?:shell|shell_command|exec_command|web_search|apply_patch|read_file)"/u.test(tools), tools);
    const call = seen.length === 1;
    const number = seen.length;
    const output = call ? { id: 'fc_fixture', type: 'function_call', call_id: 'call_fixture',
      name: 'owl_inventory', arguments: '{}', status: 'completed' }
      : { id: `msg_${number}`, type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: number === 2 ? 'Fixture evidence received.' : 'Review continued.', annotations: [] }] };
    assert.ok(!call || tools.includes('owl_inventory'), 'Review inventory tool unavailable.');
    assert.ok(!tools.includes('"custom"'), 'Unexpected executable tool in the tool catalog.');
    if (number === 2) assert.match(JSON.stringify(body.input), /SYNTHETIC-T1-ONLY/u);
    if (number >= 3) assert.match(JSON.stringify(body.input), /Fixture evidence received/u);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const response = { id: `resp_${number}`, status: 'completed', model, output: [output],
      usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110,
        input_tokens_details: { cached_tokens: 30 }, output_tokens_details: { reasoning_tokens: 0 } } };
    event(res, 'response.created', { response: { ...response, status: 'in_progress', output: [] } });
    event(res, 'response.output_item.added', { output_index: 0, item: output });
    event(res, 'response.output_item.done', { output_index: 0, item: output });
    event(res, 'response.completed', { response });
    res.end();
  } catch (error) {
    failures.push(error.message);
    if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid synthetic request' } }));
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const parameters = { binary: join(root, 'runtime', 'codex', 'codex.exe'), python: join(root, 'runtime', 'python', 'python.exe'),
  token: 'synthetic-native-token', cwd, codexHome, directory, model, endpoint: `http://127.0.0.1:${server.address().port}/v1`,
  developerInstructions: 'Use only the bounded inventory tool.',
  evidence: { inventory: () => { usedTool++; return [{ source: 'SYNTHETIC-T1-ONLY' }]; } } };
try {
  const first = await runtime.run({ ...parameters,
    prompt: 'A fictional request for the inventory tool.', signal: AbortSignal.timeout(40_000) });
  assert.equal(first.text, 'Fixture evidence received.');
  assert.equal(usedTool, 1);
  const second = await runtime.run({ ...parameters, threadId: first.threadId, prompt: 'Continue the fictional review.',
    signal: AbortSignal.timeout(40_000) });
  assert.equal(second.threadId, first.threadId);
  assert.equal(second.text, 'Review continued.');
  assert.equal(second.restored, false);
  assert.ok(Number.isFinite(second.usage?.cached), JSON.stringify(second));
  runtime.close();
  const reopened = await runtime.run({ ...parameters, threadId: first.threadId, prompt: 'Restore the fictional review.',
    signal: AbortSignal.timeout(40_000) });
  assert.equal(reopened.threadId, first.threadId);
  assert.equal(reopened.restored, true);
  assert.equal(seen.length, 4);
  console.log('PASS real bundled Codex: restricted tool dispatch, store=false, same live thread and recovery from local history.');
} catch (error) {
  console.error(JSON.stringify({ fixtureFailures: failures, requests: seen.length, usedTool }));
  throw error;
} finally { runtime.close(); await new Promise((done) => server.close(done)); }
