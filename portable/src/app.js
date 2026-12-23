const el = (id) => document.getElementById(id);
let status = { auth: {} };
let modelRequest;
let formBusy = false;
let firstState = true;
let renderedMessages;

async function api(url, input) {
  const response = await fetch(url, input === undefined ? {} : { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '本機操作未完成。');
  return result;
}

function notice(text, error = false) {
  el('status').textContent = text;
  el('status').toggleAttribute('data-error', error);
}

function busy() {
  el('start').disabled = formBusy || Boolean(status.active) || !status.auth.connected || !el('model').value || !el('targets').value.trim();
  el('login').disabled = formBusy || Boolean(status.active);
  el('ask').disabled = formBusy || Boolean(status.active) || !status.auth.connected;
  el('stop').hidden = status.active !== 'review' && status.active !== 'follow-up';
}

function options(picker, values, selected) {
  picker.replaceChildren(...values.map(({ label, id }) => new Option(label, id)));
  if (selected !== undefined) picker.value = selected;
}

async function models() {
  if (modelRequest || !status.auth.connected) return;
  options(el('model'), [{ label: '正在讀取模型', id: '' }]);
  modelRequest = api('/api/models');
  try {
    const available = (await modelRequest).models;
    if (!status.auth.connected) return;
    options(el('model'), available, (available.find(({ id }) => /-sol$/u.test(id)) ?? available[0]).id);
    el('model').disabled = false;
  } catch (error) {
    options(el('model'), [{ label: '載入失敗，請重新整理', id: '' }]);
    notice(error.message, true);
  } finally { modelRequest = undefined; busy(); }
}

function messages(job) {
  const history = job?.messages ?? [];
  const key = `${job?.id}:${history.length}`;
  if (key === renderedMessages) return;
  renderedMessages = key;
  el('messages').replaceChildren(...history.map(({ question, answer }) => {
    const article = document.createElement('article');
    const prompt = document.createElement('strong');
    prompt.textContent = question;
    const reply = document.createElement('p');
    reply.textContent = answer;
    article.append(prompt, reply);
    return article;
  }));
}

function render(next) {
  const wasConnected = status.auth.connected;
  const oldJob = status.job;
  status = next;
  const { auth, job, keepAlive: timer } = status;
  el('connection').textContent = auth.connected ? '已授權 ChatGPT 訂閱' : '尚未登入';
  el('login').textContent = auth.connected ? '中斷登入' : '登入 ChatGPT';
  if (auth.connected && !wasConnected) void models();
  if (!auth.connected && (firstState || wasConnected)) {
    options(el('model'), [{ label: '登入後可選擇', id: '' }]);
    el('model').disabled = true;
  }
  if (firstState) {
    options(el('interval'), status.intervals.map((minutes) => ({ id: String(minutes), label: `每 ${minutes} 分鐘` })),
      String(status.defaultInterval));
    if (auth.problem) notice(auth.problem, true);
  }
  if (job?.detail && (job.id !== oldJob?.id || job.detail !== oldJob?.detail) && !auth.problem) {
    notice(job.detail, job.stage === 'failed');
  }
  firstState = false;
  const hasReport = job?.stage === 'complete';
  el('results').hidden = !hasReport;
  el('dialogue').hidden = !job?.canResume;
  if (hasReport) el('download').href = `/api/report?id=${encodeURIComponent(job.id)}`;
  messages(job);
  const ongoing = ['waiting', 'sending'].includes(timer?.stage);
  el('keep-start').disabled = ongoing || !auth.connected;
  el('keep-stop').hidden = !ongoing;
  el('keep-status').textContent = ongoing
    ? `${timer.nextAt ? `下次 ${new Date(timer.nextAt).toLocaleTimeString('zh-TW')}　` : ''}已送 ${timer.sent} 次${timer.usage ? `　快取 ${timer.usage.cached} / ${timer.usage.input}` : ''}`
    : ({ 'cache-miss': '上次沒有命中快取，已停止。', failed: '續留未完成，排程已停止。', finished: '這輪續留已結束。',
      disconnected: '瀏覽器頁面已中斷，排程已停止。' })[timer?.stage] || '續留會送出簡短訊息並使用訂閱額度。';
  busy();
}

async function refresh() { render(await api('/api/state')); }

async function task(action) {
  if (formBusy) return;
  formBusy = true;
  busy();
  try { await action(); }
  catch (error) { notice(error.message, true); }
  finally { formBusy = false; busy(); }
}

const paths = (id) => el(id).value.split(/\r?\n/u).map((path) => path.trim()).filter(Boolean);
for (const id of ['targets', 'references']) {
  try { el(id).value = sessionStorage.getItem(`owl-${id}`) || ''; } catch { /* Optional browser state. */ }
  el(id).addEventListener('input', () => {
    try { sessionStorage.setItem(`owl-${id}`, el(id).value); } catch { /* Optional browser state. */ }
    busy();
  });
}

el('login').addEventListener('click', () => task(async () => {
  if (status.auth.connected) { render(await api('/api/logout', {})); return; }
  location.assign((await api('/api/login', {})).url);
}));
document.querySelectorAll('[data-pick]').forEach((button) => button.addEventListener('click', () => task(async () => {
  const role = button.dataset.pick;
  const { files } = await api('/api/select', { role });
  const field = el(role === 'target' ? 'targets' : 'references');
  if (files.length) { field.value = files.join('\n'); field.dispatchEvent(new Event('input')); }
})));
el('demo').addEventListener('click', () => task(async () => {
  const result = await api('/api/demo', {});
  for (const id of ['targets', 'references']) { el(id).value = result[id].join('\n'); el(id).dispatchEvent(new Event('input')); }
  notice('已載入三份虛構 PDF。登入後可用來試跑審查。');
}));
el('review-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void task(async () => {
    await api('/api/review', { targets: paths('targets'), references: paths('references'), model: el('model').value,
      effort: el('effort').value, keepAlive: el('auto-keep').checked, interval: Number(el('interval').value) });
    notice('已送出本機審查。');
    await refresh();
  });
});
el('stop').addEventListener('click', async () => {
  try { render(await api('/api/stop', {})); } catch (error) { notice(error.message, true); }
});
el('open-report').addEventListener('click', () => task(() => api('/api/open-report', { id: status.job.id })));
el('ask-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void task(async () => {
    const question = el('question').value.trim();
    if (!question) return;
    notice('正在同一段審查對話裡提問。');
    const result = await api('/api/follow-up', { id: status.job.id, question });
    el('question').value = '';
    notice(!result.sourceAvailable ? 'GPT 已回覆。原檔已移動或變更，本次沿用既有審查紀錄。'
      : result.restored ? 'GPT 已從本機審查紀錄接續回答。' : 'GPT 已在原審查對話回覆。');
    await refresh();
  });
});
el('keep-start').addEventListener('click', () => task(async () => {
  render(await api('/api/start-keep-alive', { id: status.job.id, interval: Number(el('interval').value), consent: true }));
}));
el('keep-stop').addEventListener('click', () => task(async () => render(await api('/api/stop-keep-alive', {}))));
el('model').addEventListener('change', busy);
refresh().catch((error) => notice(error.message, true));
setInterval(() => refresh().catch(() => {}), 1700);
