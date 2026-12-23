import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.argv[2]) throw new Error('Pass the independently staged portable directory.');
const root = resolve(process.argv[2]);
const { startPortable } = await import(pathToFileURL(join(root, 'src', 'server.mjs')));
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256' };
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const dataDir = join(root, `smoke-test-data-${randomUUID()}`);
let officialRequest;
let jobThread;
let calls = 0;

async function oauthFixture(url, options) {
  assert.ok(url.startsWith('https://auth.openai.com/') || url === 'https://api.openai.com/v1/models');
  if (url.endsWith('/models')) {
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    return Response.json({ models: [
      { slug: 'fixture-sol', display_name: 'Fixture Sol', visibility: 'list' },
      { slug: 'fixture-hidden', display_name: 'Hidden', visibility: 'hidden' },
    ] });
  }
  if (url.endsWith('/jwks.json')) return Response.json({ keys: [key] });
  assert.equal(options.body.get('code'), 'fictional-code');
  assert.equal(options.body.get('redirect_uri'), officialRequest.get('redirect_uri'));
  assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), officialRequest.get('code_challenge'));
  const now = Math.floor(Date.now() / 1000);
  const jwt = `${encode({ alg: 'RS256', kid: key.kid })}.${encode({
    exp: now + 60, iat: now, iss: 'https://auth.openai.com', aud: 'oaiapp_review_fixture',
    sub: 'fixture-user', nonce: officialRequest.get('nonce'),
  })}`;
  const signature = sign('RSA-SHA256', Buffer.from(jwt), privateKey).toString('base64url');
  return Response.json({ token_type: 'Bearer', access_token: 'fixture-token', id_token: `${jwt}.${signature}`,
    expires_in: 3600, scope: 'openid resource.invoke chatgpt.tokens.use.direct' });
}

const app = await startPortable({ root, dataDir, fetcher: oauthFixture,
  executeAgent: async ({ evidence, schema, threadId, onThread, token, model, cwd }) => {
    assert.equal(token, 'fixture-token');
    assert.equal(model, 'fixture-sol');
    assert.equal(cwd, join(dataDir, 'agent-workspace'));
    calls += 1;
    if (!schema) {
      assert.equal(threadId, jobThread);
      assert.ok(evidence.inventory().length === 3);
      return { threadId, text: '這則意見要求核對設定壓力。', usage: { input: 87, cached: 42 } };
    }
    const inventory = await evidence.inventory();
    assert.deepEqual(inventory.map(({ source }) => source), ['T1', 'R1', 'R2']);
    assert.ok(!JSON.stringify(inventory).includes('.pdf'));
    assert.ok((await evidence.search({ source: '../../outside', term: 'Set pressure', page: 0 })).error);
    const select = async (source, page) => {
      const result = await evidence.search({ source, term: 'pressure', page });
      const hit = result.results.find(({ excerpt }) => /\d+\.\d+\s+bar/iu.test(excerpt)) ?? result.results[0];
      assert.ok(hit, JSON.stringify(result));
      assert.ok(hit.excerpt.length < 90);
      return hit.id;
    };
    const [target, project, vendor, earlier, later] = await Promise.all([
      select('T1', 1), select('R1', 1), select('R2', 1), select('T1', 5), select('T1', 6),
    ]);
    const issue = (track, source, page, title, ids, tag) => ({
      track, source, page, title, classification: 'clarification-required', tags: [tag],
      problem: '虛構設定壓力記錄不同。', action: '請核對原資料後修正。',
      comment_en: 'Confirm the pressure on page 1 of this document.', comment_zh: '請確認本文件的設定壓力。', evidence: ids,
    });
    jobThread = 'fixture-thread';
    await onThread(jobThread);
    return { threadId: jobThread, text: JSON.stringify({ summary: '三類虛構問題測試。', checked: [], issues: [
      issue('main', 'T1', 1, '虛構比對差異', [target, project], 'DEMO-PSV-101'),
      issue('target', 'T1', 5, '虛構受審文件差異', [earlier, later], 'DEMO-PSV-103'),
      issue('reference', 'R2', 1, '虛構參考文件差異', [vendor, project], 'DEMO-PSV-101'),
    ] }) };
  },
});

try {
  const page = await fetch(`${app.origin}/`);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  assert.match(await page.text(), /Reviewer Owl 可攜版/u);
  const get = (url) => fetch(`${app.origin}${url}`, { headers: { Cookie: cookie } });
  const post = (url, data, origin = app.origin) => fetch(`${app.origin}${url}`, { method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  assert.equal((await post('/api/login', {}, 'https://unrelated.example')).status, 403);
  assert.equal((await get('/api/models')).status, 401);
  officialRequest = new URL((await (await post('/api/login', {})).json()).url).searchParams;
  assert.equal(officialRequest.get('agent_name_hint'), 'Reviewer-Owl-Portable');
  const callback = new URL(officialRequest.get('redirect_uri'));
  callback.search = new URLSearchParams({ code: 'fictional-code', client_id: 'oaiapp_review_fixture', state: officialRequest.get('state') });
  assert.equal((await fetch(callback, { redirect: 'manual', headers: { Cookie: cookie } })).status, 303);
  assert.equal((await (await get('/api/state')).json()).auth.connected, true);
  assert.deepEqual((await (await get('/api/models')).json()).models, [{ id: 'fixture-sol', label: 'Fixture Sol' }]);
  const demo = await (await post('/api/demo', {})).json();
  assert.equal(demo.targets?.length, 1, JSON.stringify(demo));
  assert.equal(demo.references.length, 2);
  const start = await post('/api/review', { ...demo, model: 'fixture-sol' });
  assert.equal(start.status, 202, await start.text());
  let state;
  for (let i = 0; i < 350; i++) {
    state = await (await get('/api/state')).json();
    if (state.job && state.job.stage !== 'running') break;
    await new Promise((done) => setTimeout(done, 200));
  }
  assert.equal(state.job?.stage, 'complete', JSON.stringify(state));
  assert.equal(state.job.issueCount, 3);
  const html = await (await get(`/api/report?id=${state.job.id}`)).text();
  for (const expected of ['虛構比對差異', '虛構受審文件差異', '虛構參考文件差異', '設定壓力', 'data:image/png;base64']) {
    assert.ok(html.includes(expected), expected);
  }
  const reportJson = JSON.parse(await readFile(join(dataDir, 'reviews', state.job.id, 'review.json'), 'utf8'));
  assert.deepEqual(reportJson.issues.map(({ track }) => track), ['main', 'target', 'reference']);
  assert.equal(reportJson.issues[0].comment_placement.page, 1);
  assert.ok(reportJson.issues[0].evidence.length > 0);
  const answer = await (await post('/api/follow-up', { id: state.job.id, question: '如何回覆廠商？' })).json();
  assert.equal(answer.answer, '這則意見要求核對設定壓力。');
  assert.equal(calls, 2);
  const scheduled = await (await post('/api/start-keep-alive', { id: state.job.id, interval: 20, consent: true })).json();
  assert.equal(scheduled.keepAlive.stage, 'waiting');
  assert.equal(scheduled.keepAlive.sent, 0);
  assert.equal((await (await post('/api/stop-keep-alive', {})).json()).keepAlive.stage, 'stopped');
  assert.equal((await (await post('/api/logout', {})).json()).auth.connected, false);
  const install = await readFile(join(dataDir, 'installation.json'), 'utf8');
  assert.ok(!install.includes('fixture-token'));
  console.log('PASS isolated portable package: browser OAuth callback, account models, PDF indexing, three report groups, evidence, same-thread follow-up, opt-in timer.');
} finally { await app.close(); }
