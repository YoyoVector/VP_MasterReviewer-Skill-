const session = document.querySelector('meta[name="owl-session"]').content;
const form = document.querySelector('#review-form');
const sections = [...form.querySelectorAll('[data-role]')];
const startButton = document.querySelector('#start-review');
const statusSection = document.querySelector('#review-status');
const reportButton = document.querySelector('#open-report');
const downloadButton = document.querySelector('#download-report');
const reportActions = document.querySelector('#report-actions');
const stopActions = document.querySelector('#stop-actions');
const stopButton = document.querySelector('#stop-review');
const codexButton = document.querySelector('#open-codex');
const keepAlivePanel = document.querySelector('#keep-alive-panel');
const keepAliveStatus = document.querySelector('#keep-alive-status');
const keepAliveToggle = document.querySelector('#keep-alive-toggle');
const keepAliveSettings = document.querySelector('#keep-alive-settings');
const keepAliveEnabled = document.querySelector('#keep-alive-enabled');
const keepAliveInterval = document.querySelector('#keep-alive-interval');
const duration = document.querySelector('#review-duration');
const durationLabel = duration.querySelector('span');
const durationTime = duration.querySelector('time');
const activeStages = new Set(['checking', 'running', 'stopping']);
const pathDialog = document.querySelector('#path-dialog');
const pathInput = document.querySelector('#path-input');
const noticeDialog = document.querySelector('#notice-dialog');
const claudeWarning = document.querySelector('#claude-warning');
const modelSelect = document.querySelector('#model-select');
const effortSelect = document.querySelector('#effort-select');
const customModel = document.querySelector('#custom-model');
const customModelField = document.querySelector('#custom-model-field');
const refreshModels = document.querySelector('#refresh-models');
const keyDialog = document.querySelector('#key-dialog');
const keyForm = document.querySelector('#key-form');
const keyInput = document.querySelector('#key-input');
const keyFeedback = document.querySelector('#key-feedback');
const deepseekControls = document.querySelector('#deepseek-controls');
const forgetKey = document.querySelector('#forget-key');
const preferencesDialog = document.querySelector('#preferences-dialog');
const demoButton = document.querySelector('#start-demo');
const progressEffects = [...document.querySelectorAll('input[name="progress-effect"]')];
const themeButtons = [...document.querySelectorAll('[data-set-theme]')];
const phaseSteps = [...document.querySelectorAll('[data-review-phase]')];
const progressBar = document.querySelector('#progress-bar');
const reviewMeter = document.querySelector('#review-meter');
const privacyDialog = document.querySelector('#privacy-dialog');
const privacyStatus = document.querySelector('#privacy-status');
const privacyResults = document.querySelector('#privacy-results');
const transferSummary = document.querySelector('#transfer-summary');
const files = { targets: [], references: [] };
const tuning = { codex: { model: '', effort: '' }, claude: { model: '', effort: '' }, deepseek: { model: '', effort: '' } };
const engineLabels = { codex: 'GPT (codex)', claude: 'Claude (Claude Code)', deepseek: 'DeepSeek API' };
const effortLevels = { codex: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], claude: ['low', 'medium', 'high', 'xhigh', 'max'], deepseek: ['none', 'low', 'high', 'max'] };
const effortNames = { none: '關閉', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max', ultra: 'Ultra' };
const deepseekDefault = { model: 'deepseek-flash', label: 'DeepSeek Flash', isDefault: true, defaultEffort: 'none', efforts: effortLevels.deepseek };
const catalog = {};
const syncing = new Set();
const catalogMessages = {};
const desktop = window.chrome?.webview;
const canDropFiles = typeof desktop?.postMessageWithAdditionalObjects === 'function';
let pasteRole;
let browsingRole;
let busy = false;
let activeReport;
let statusTimer;
let durationTimer;
let elapsedBaseline;
let stopping = false;
let changingKeepAlive = false;
let latestState = { stage: 'idle', version: 0 };
let appliedDemoId;
let settingsEngine = form.elements.engine.value;
let deepseekKey = '';
let keyAttempt = 0;
let privacyPending = false;

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  for (const button of themeButtons) button.setAttribute('aria-pressed', String(button.dataset.setTheme === theme));
  desktop?.postMessage(`theme:${theme}`);
}

function savePreference(name, value) {
  document.cookie = `${name}=${value}; Path=/; Max-Age=31536000; SameSite=Strict`;
}

for (const button of themeButtons) button.addEventListener('click', () => {
  const theme = button.dataset.setTheme;
  savePreference('reviewer_owl_theme', theme);
  applyTheme(theme);
});
applyTheme(document.documentElement.dataset.theme);

if (preferencesDialog) {
  document.querySelector('#open-preferences').addEventListener('click', () => preferencesDialog.showModal());
  const storedEffect = document.cookie.match(/(?:^|;\s*)reviewer_owl_progress_effect=([a-z]+)(?:;|$)/u)?.[1];
  const effect = progressEffects.find((option) => option.value === storedEffect) ?? progressEffects.find((option) => option.defaultChecked);
  effect.checked = true;
  document.documentElement.dataset.progressEffect = effect.value;
  for (const option of progressEffects) option.addEventListener('change', () => {
    document.documentElement.dataset.progressEffect = option.value;
    savePreference('reviewer_owl_progress_effect', option.value);
  });
}

async function request(route, data, format = 'json', keepalive = false) {
  const unavailable = { title: '無法連線到本機啟動器', detail: '請重新開啟 Reviewer Owl.cmd。已啟動的審查可能仍在背景執行。' };
  const options = { headers: { 'X-Owl-Session': session }, keepalive };
  if (data !== undefined) {
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(data);
  }
  try {
    const response = await fetch(`/api/${route}`, options);
    if (response.ok && format === 'blob') return { blob: await response.blob() };
    const body = await response.json();
    if (!response.ok) return { issue: body.issue ?? unavailable };
    return body;
  } catch {
    return { issue: unavailable };
  }
}

function showNotice({ title, detail }) {
  document.querySelector('#notice-title').textContent = title;
  document.querySelector('#notice-detail').textContent = detail;
  if (!noticeDialog.open) noticeDialog.showModal();
}

function pageRanges(pages) {
  const ranges = [];
  for (const page of pages) {
    const last = ranges.at(-1);
    if (last && page === last[1] + 1) last[1] = page;
    else ranges.push([page, page]);
  }
  return ranges.map(([first, last]) => first === last ? first : `${first}–${last}`).join('、');
}

function addPrivacyResult(tag, content) {
  const element = document.createElement(tag);
  element.textContent = content;
  privacyResults.append(element);
  return element;
}

async function renderPrivacyScan(scan) {
  privacyStatus.textContent = `已在本機檢查 ${scan.pages} 頁。`;
  const warnings = Object.entries(scan.warnings);
  if (warnings.length) {
    addPrivacyResult('h3', '疑似保密警語');
    const list = addPrivacyResult('ul', '');
    for (const [label, pages] of warnings) {
      const item = document.createElement('li');
      item.textContent = `${label} · 第 ${pageRanges(pages)} 頁`;
      list.append(item);
    }
    addPrivacyResult('p', '如需對外提供，請改用經核准的版本。移除警語不會變更文件權限。');
  }
  if (scan.possibleLogos.length) {
    addPrivacyResult('h3', '疑似 Logo 或識別圖樣');
    addPrivacyResult('p', `第 ${pageRanges(scan.possibleLogos)} 頁。請核對是否為須去敏的公司標誌或印章。`);
  }
  if (scan.manualPages.length) {
    addPrivacyResult('p', `第 ${pageRanges(scan.manualPages)} 頁的文字辨識不完整，需人工確認。`);
  }
  if (scan.visualReviewPages.length) {
    addPrivacyResult('p', `第 ${pageRanges(scan.visualReviewPages)} 頁包含掃描圖或大型圖樣，請人工確認圖中有無 Logo。`);
  }
  if (!warnings.length && !scan.possibleLogos.length && !scan.manualPages.length && !scan.visualReviewPages.length) {
    addPrivacyResult('p', '本次未偵測到常見警語或疑似 Logo。請依原件和文件權限判斷是否適合分享。');
  }
  if (!scan.thumbnails.length) return;
  const previews = addPrivacyResult('div', '');
  previews.className = 'privacy-previews';
  for (const { page, png } of scan.thumbnails) {
    try {
      const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `第 ${page} 頁的疑似識別圖樣`);
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close();
      const figure = document.createElement('figure');
      const caption = document.createElement('figcaption');
      caption.textContent = `第 ${page} 頁`;
      figure.append(canvas, caption);
      previews.append(figure);
    } catch {
      // The listed page remains available for manual confirmation.
    }
  }
}

async function inspectPrivacy(path, name) {
  if (busy || privacyPending) return;
  document.querySelector('#privacy-file').textContent = name;
  privacyResults.replaceChildren();
  privacyStatus.textContent = '正在本機檢查 PDF…';
  privacyDialog.showModal();
  privacyPending = true;
  setBusy(busy);
  try {
    const result = await request('privacy-scan', { path });
    if (result.issue) privacyStatus.textContent = `${result.issue.title}。${result.issue.detail}`;
    else await renderPrivacyScan(result.scan);
  } finally {
    privacyPending = false;
    setBusy(busy);
  }
}

function updateTransferSummary() {
  const count = files.targets.length + files.references.length;
  transferSummary.hidden = !count;
  transferSummary.textContent = count ? `${engineLabels[form.elements.engine.value]} · ${count} 個來源僅傳必要證據` : '';
}

function renderFiles() {
  for (const section of sections) {
    const role = section.dataset.role;
    const picker = section.querySelector('.picker');
    const list = section.querySelector('ul');
    const rows = files[role].map((path) => {
      const name = path.split(/[\\/]/u).filter(Boolean).at(-1) || path;
      const row = document.createElement('li');
      row.title = path;
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('class', 'file-icon');
      icon.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', '#icon-document');
      icon.append(use);
      const filename = document.createElement('span');
      filename.className = 'file-name';
      filename.textContent = name;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove-file';
      remove.setAttribute('aria-label', `移除 ${name}`);
      remove.innerHTML = '<svg aria-hidden="true"><use href="#icon-close"/></svg>';
      remove.disabled = busy;
      remove.addEventListener('click', () => {
        files[role] = files[role].filter((entry) => entry !== path);
        renderFiles();
        section.querySelector('[data-action="browse"]').focus();
      });
      const inspect = document.createElement('button');
      inspect.type = 'button';
      inspect.className = 'text-button file-privacy';
      inspect.textContent = '分享檢查';
      inspect.setAttribute('aria-label', `檢查 ${name} 的分享風險`);
      inspect.setAttribute('aria-haspopup', 'dialog');
      inspect.disabled = busy || privacyPending;
      inspect.addEventListener('click', () => inspectPrivacy(path, name));
      row.append(icon, filename, inspect, remove);
      return row;
    });
    list.replaceChildren(...rows);
    list.hidden = !rows.length;
    picker.classList.toggle('has-files', rows.length > 0);
    picker.querySelector('[data-action="browse"]').textContent = rows.length ? '新增檔案' : '選擇檔案';
  }
  updateTransferSummary();
}

function addFiles(role, paths) {
  const existing = new Set(files[role].map((path) => path.toLowerCase()));
  for (const path of paths) {
    const key = path.toLowerCase();
    if (existing.has(key)) continue;
    existing.add(key);
    files[role].push(path);
  }
  renderFiles();
}

async function addLocalPaths(role, paths) {
  if (!paths.length) return true;
  setBusy(true);
  const response = await request('paths', { paths });
  setBusy(false);
  if (response.issue) {
    showNotice(response.issue);
    return false;
  }
  addFiles(role, response.paths);
  return true;
}

function setBusy(nextBusy, label = '開始審查') {
  busy = nextBusy;
  for (const control of form.querySelectorAll('button, input, select')) control.disabled = busy;
  refreshModels.disabled = busy || syncing.has(settingsEngine) || (settingsEngine === 'deepseek' && !deepseekKey);
  reportButton.disabled = busy;
  downloadButton.disabled = busy;
  demoButton.disabled = busy || privacyPending;
  if (privacyPending) {
    for (const button of form.querySelectorAll('.file-privacy')) button.disabled = true;
    startButton.disabled = true;
  }
  startButton.querySelector('span').textContent = label;
}

function updateDuration() {
  const { stage, elapsedMs } = latestState;
  duration.hidden = !Number.isFinite(elapsedMs);
  if (duration.hidden) return;
  const active = activeStages.has(stage);
  const seconds = Math.floor((active ? performance.now() - elapsedBaseline : elapsedMs) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = seconds % 60;
  const display = [hours, minutes, remainder].map((part) => String(part).padStart(2, '0')).join(':');
  durationLabel.textContent = active ? '已用時間' : '總耗時';
  durationTime.dateTime = `PT${hours}H${minutes}M${remainder}S`;
  durationTime.textContent = display;
}

function isKeepingAlive(state) {
  return state?.stage === 'waiting' || state?.stage === 'sending';
}

function updateKeepAlive(status) {
  keepAlivePanel.hidden = !status;
  if (!status) return;
  const active = isKeepingAlive(status);
  keepAliveToggle.disabled = changingKeepAlive;
  keepAliveToggle.textContent = active ? '停止續留' : '開始續留';
  const localTime = value => new Date(value).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
  const descriptions = {
    off: '可開始續留本次審查的原對話。',
    waiting: status.nextAt ? `下次 ${localTime(status.nextAt)} 發送` : `本輪將於 ${localTime(status.endsAt)} 結束`,
    sending: '正在原對話發送「請稍等」',
    stopped: '續留已停止',
    opened: '已停止續留，可在 VS Code 繼續原對話',
    finished: '本輪續留時間已到',
    failed: '未能續接原對話，已停止自動發送',
    disconnected: '啟動器畫面已離線，續留已停止',
    'cache-miss': '最近一次沒有命中快取，已停止自動發送',
  };
  const details = [descriptions[status.stage]];
  if (status.sent) details.push(`已送出 ${status.sent} 次`);
  if (status.usage) details.push(`最近一次快取 ${status.usage.cached.toLocaleString()} / ${status.usage.input.toLocaleString()} input tokens`);
  const message = details.join(' · ');
  if (keepAliveStatus.textContent !== message) keepAliveStatus.textContent = message;
}

function showState(state) {
  if (state.version < latestState.version) return;
  const active = activeStages.has(state.stage);
  const now = performance.now();
  const currentElapsed = active && activeStages.has(latestState.stage) && state.id === latestState.id
    ? now - elapsedBaseline : 0;
  elapsedBaseline = now - Math.max(state.elapsedMs ?? 0, currentElapsed);
  latestState = state;
  setBusy(active, state.stage === 'checking' ? '正在檢查…' : state.stage === 'stopping' ? '正在停止…' : active ? '審查進行中…' : '開始審查');
  if (state.demoInputs && state.id !== appliedDemoId) {
    const { targets, references } = state.demoInputs;
    files.targets = [...targets];
    files.references = [...references];
    appliedDemoId = state.id;
    renderFiles();
  }
  statusSection.hidden = state.stage === 'idle';
  statusSection.dataset.state = state.stage;
  const phase = active ? state.phase || 'prepare' : '';
  statusSection.dataset.phase = phase;
  document.querySelector('#review-phases').hidden = !active;
  const position = phaseSteps.findIndex((step) => step.dataset.reviewPhase === phase);
  for (const [index, step] of phaseSteps.entries()) {
    if (index === position) step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
    step.classList.toggle('phase-past', index < position);
  }
  document.querySelector('#status-title').textContent = state.title || '';
  document.querySelector('#status-detail').textContent = state.detail || '';
  activeReport = state.stage === 'complete' ? state.id : null;
  reportActions.hidden = !activeReport;
  codexButton.hidden = !activeReport || !state.threadId;
  updateKeepAlive(state.keepAlive);
  stopActions.hidden = !active || !state.id;
  stopButton.disabled = stopping || state.stage === 'stopping';
  stopButton.textContent = stopButton.disabled ? '正在停止…' : '停止審查';
  clearInterval(durationTimer);
  updateDuration();
  if (active) durationTimer = setInterval(updateDuration, 250);
  document.querySelector('#review-animation').hidden = !active;
  const showProgress = Number.isFinite(state.progress);
  document.querySelector('#review-estimate').hidden = !showProgress;
  progressBar.value = state.progress ?? 0;
  reviewMeter?.style.setProperty('--progress-width', `${progressBar.value}%`);
  reviewMeter?.toggleAttribute('data-animate-progress', active);
  document.querySelector('#progress-qualifier').textContent = active ? '約' : '';
  document.querySelector('#progress-label').textContent = showProgress ? `${state.progress}%` : '';
  clearTimeout(statusTimer);
  if (active) statusTimer = setTimeout(readState, 1000);
  else if (isKeepingAlive(state.keepAlive)) statusTimer = setTimeout(readState, 3000);
}

async function readState() {
  const response = await request('state');
  if (response.issue) {
    if (activeStages.has(latestState.stage)) {
      document.querySelector('#status-detail').textContent = '與本機啟動器的連線中斷，正在重新連線。';
      statusTimer = setTimeout(readState, 2000);
    } else if (isKeepingAlive(latestState.keepAlive)) {
      keepAliveStatus.textContent = '與本機啟動器的連線中斷，正在重新連線。';
      statusTimer = setTimeout(readState, 3000);
    }
    return;
  }
  showState(response.state);
}

function selectedModel() {
  return modelSelect.value === '__custom__' ? customModel.value.trim() : modelSelect.value;
}

function modelList() {
  return catalog[settingsEngine] ?? (settingsEngine === 'deepseek' ? [deepseekDefault] : []);
}

function refreshEffortOptions(value = effortSelect.value) {
  const list = modelList();
  const selection = modelSelect.value ? list.find((entry) => entry.model === modelSelect.value) : list.find((entry) => entry.isDefault);
  const allowed = selection?.efforts ?? effortLevels[settingsEngine];
  const preset = selection?.defaultEffort;
  const defaultLabel = preset ? `${selection.applyDefaultEffort ? 'Reviewer Owl 預設' : '預設'} · ${effortNames[preset] ?? preset}` : '工具預設 · 強度未回報';
  effortSelect.replaceChildren(new Option(defaultLabel, ''), ...allowed.map((level) => new Option(effortNames[level] ?? level, level)));
  effortSelect.value = allowed.includes(value) ? value : '';
  customModelField.hidden = modelSelect.value !== '__custom__';
}

function displayModels({ model, effort }) {
  const list = modelList();
  const preset = list.find((entry) => entry.isDefault);
  const defaultModel = preset?.defaultModelLabel || preset?.label;
  const label = defaultModel ? `預設 · ${defaultModel}` : '工具預設 · 型號未回報';
  modelSelect.replaceChildren(new Option(label, ''), ...list.filter((entry) => entry.model).map((entry) => new Option(entry.label, entry.model)), new Option('輸入模型識別碼', '__custom__'));
  const custom = model && !list.some((entry) => entry.model === model);
  modelSelect.value = custom ? '__custom__' : model;
  customModel.value = custom ? model : '';
  refreshEffortOptions(effort);
}

function showCatalogStatus() {
  const provider = settingsEngine;
  const missingKey = provider === 'deepseek' && !deepseekKey;
  document.querySelector('#catalog-status').textContent = missingKey ? '驗證金鑰後同步 DeepSeek 模型。'
    : catalogMessages[provider] ?? '';
  refreshModels.disabled = busy || syncing.has(provider) || missingKey;
}

async function syncModels() {
  const engine = settingsEngine;
  if (syncing.has(engine) || (engine === 'deepseek' && !deepseekKey)) return;
  syncing.add(engine);
  catalogMessages[engine] = `正在讀取 ${engineLabels[engine]} 的模型與預設值…`;
  showCatalogStatus();
  const response = await request('models', { engine, ...(engine === 'deepseek' && { apiKey: deepseekKey }) });
  syncing.delete(engine);
  if (response.issue) {
    catalogMessages[engine] = `${response.issue.title}。${response.issue.detail}`;
  } else {
    catalog[engine] = response.models;
    catalogMessages[engine] = '';
    if (settingsEngine === engine) displayModels({ model: selectedModel(), effort: effortSelect.value });
  }
  showCatalogStatus();
}

function switchEngine() {
  updateTransferSummary();
  settingsEngine = form.elements.engine.value;
  displayModels(tuning[settingsEngine]);
  const deepseek = settingsEngine === 'deepseek';
  deepseekControls.hidden = !deepseek;
  keepAliveSettings.hidden = settingsEngine !== 'codex';
  document.querySelector('#engine-note').textContent = deepseek
    ? '只檢查有文字的 PDF 壓力欄位。文件內的查核留在本機，跨文件差異只傳匿名比對結果。'
    : '使用所選工具在 VS Code 的登入。';
  showCatalogStatus();
  if (!catalog[settingsEngine]) void syncModels();
}

function saveTuning() {
  tuning[settingsEngine] = { model: selectedModel(), effort: effortSelect.value };
}

for (const radio of form.elements.engine) radio.addEventListener('change', () => {
  if (radio.value !== 'claude') {
    switchEngine();
    return;
  }
  form.elements.engine.value = settingsEngine;
  claudeWarning.returnValue = '';
  claudeWarning.showModal();
});
claudeWarning.addEventListener('close', () => {
  if (claudeWarning.returnValue) {
    form.elements.engine.value = claudeWarning.returnValue;
    switchEngine();
  }
  form.querySelector('input[name="engine"]:checked').focus();
});
refreshModels.addEventListener('click', syncModels);
modelSelect.addEventListener('change', () => { refreshEffortOptions(); saveTuning(); });
effortSelect.addEventListener('change', saveTuning);
customModel.addEventListener('input', saveTuning);

function updateKeyStatus() {
  forgetKey.hidden = !deepseekKey;
  document.querySelector('#key-status').textContent = deepseekKey ? '金鑰已驗證，僅供這個視窗使用。' : '金鑰僅供這個視窗使用。';
  showCatalogStatus();
}

document.querySelector('#deepseek-key').addEventListener('click', () => {
  keyInput.value = '';
  keyFeedback.hidden = true;
  keyDialog.showModal();
});
keyDialog.addEventListener('close', () => { keyInput.value = ''; keyAttempt++; });
forgetKey.addEventListener('click', () => {
  deepseekKey = '';
  delete catalog.deepseek;
  tuning.deepseek = { model: '', effort: '' };
  displayModels(tuning.deepseek);
  updateKeyStatus();
});
keyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const key = keyInput.value.trim();
  if (!key) return;
  const attempt = ++keyAttempt;
  keyInput.value = '';
  keyFeedback.hidden = false;
  keyFeedback.textContent = '正在向 DeepSeek 驗證…';
  const submit = keyForm.querySelector('[type="submit"]');
  submit.disabled = true;
  const result = await request('models', { engine: 'deepseek', apiKey: key });
  submit.disabled = false;
  if (!keyDialog.open || attempt !== keyAttempt) return;
  if (result.issue) {
    keyFeedback.textContent = `${result.issue.title}。${result.issue.detail}`;
    keyInput.focus();
    return;
  }
  deepseekKey = key;
  catalog.deepseek = result.models;
  displayModels(tuning.deepseek);
  updateKeyStatus();
  keyDialog.close();
});
window.addEventListener('pagehide', () => { deepseekKey = ''; keyInput.value = ''; });

for (const section of sections) {
  const role = section.dataset.role;
  section.querySelector('[data-action="browse"]').addEventListener('click', async () => {
    setBusy(true);
    if (desktop) {
      browsingRole = role;
      desktop.postMessage(`browse:${role}`);
      return;
    }
    const response = await request('browse', { role });
    setBusy(false);
    if (response.issue) showNotice(response.issue);
    else addFiles(role, response.paths);
  });
  section.querySelector('[data-action="paste"]').addEventListener('click', () => {
    pasteRole = role;
    document.querySelector('#path-title').textContent = role === 'targets' ? '新增受審文件' : '新增參考資料';
    pathInput.value = '';
    pathDialog.showModal();
  });

  if (canDropFiles) {
    const picker = section.querySelector('.picker');
    picker.querySelector('.drop-hint').hidden = false;
    picker.addEventListener('dragover', (event) => {
      if (busy || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      picker.classList.add('is-dragged-over');
    });
    picker.addEventListener('dragleave', (event) => {
      if (!picker.contains(event.relatedTarget)) picker.classList.remove('is-dragged-over');
    });
    picker.addEventListener('drop', (event) => {
      picker.classList.remove('is-dragged-over');
      if (busy || !event.dataTransfer.files.length) return;
      event.preventDefault();
      try {
        desktop.postMessageWithAdditionalObjects(`drop:${role}`, event.dataTransfer.files);
      } catch {
        showNotice({ title: '無法取得拖曳檔案', detail: '請從檔案總管拖曳本機檔案，或按「選擇檔案」。' });
      }
    });
  }
}

for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    if (type === 'drop' && !canDropFiles && event.target instanceof Element && event.target.closest('.picker')) {
      showNotice({ title: '請從 Reviewer Owl 視窗拖曳', detail: '雙擊 Reviewer Owl.cmd 可開啟支援拖曳的本機視窗。' });
    }
    event.preventDefault();
  });
}

desktop?.addEventListener('message', async ({ data }) => {
  if (data?.action === 'save' && data.id === activeReport) {
    downloadButton.disabled = busy;
    if (data.error) showNotice({ title: '無法儲存 HTML 報告', detail: data.error });
    return;
  }
  if (!data || !Object.hasOwn(files, data.role) || !Array.isArray(data.paths)) return;
  if (data.action === 'browse') {
    if (browsingRole !== data.role) return;
    browsingRole = null;
    setBusy(false);
  } else if (data.action === 'drop' && !busy) {
    if (!data.paths.length) {
      showNotice({ title: '找不到本機檔案路徑', detail: '請先將檔案存到本機，再從檔案總管拖曳。' });
      return;
    }
  } else {
    return;
  }
  await addLocalPaths(data.role, data.paths);
});

document.querySelector('#path-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const paths = pathInput.value.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  if (!paths.length) return;
  if (await addLocalPaths(pasteRole, paths)) pathDialog.close();
});

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => document.getElementById(button.dataset.close).close());
}

async function submitReview(route, payload) {
  clearTimeout(statusTimer);
  setBusy(true, '正在檢查…');
  window.scrollTo({ top: 0, behavior: 'instant' });
  const result = await request(route, payload);
  if (result.issue) {
    showState(latestState);
    showNotice(result.issue);
    return;
  }
  showState(result.state);
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy || privacyPending) return;
  if (!files.targets.length) {
    showNotice({ title: '請新增受審文件', detail: '請選擇至少一份受審文件，或貼上受審資料夾的本機路徑。' });
    return;
  }
  const engine = form.elements.engine.value;
  if (engine === 'deepseek' && !deepseekKey) {
    document.querySelector('#deepseek-key').click();
    return;
  }
  if (modelSelect.value === '__custom__' && !selectedModel()) {
    customModel.focus();
    return;
  }
  saveTuning();
  const model = tuning[engine].model;
  const preset = modelList().find((entry) => model ? entry.model === model : entry.isDefault);
  const effort = tuning[engine].effort || (preset?.applyDefaultEffort ? preset.defaultEffort : '');
  void submitReview('start', {
    ...files, engine, model, effort,
    ...(engine === 'codex' && { keepAlive: keepAliveEnabled.checked, keepAliveInterval: Number(keepAliveInterval.value) }),
    ...(engine === 'deepseek' && { apiKey: deepseekKey }),
  });
});

demoButton.addEventListener('click', () => {
  if (busy || privacyPending) return;
  preferencesDialog.close();
  void submitReview('start-demo', {});
});

stopButton.addEventListener('click', async () => {
  if (stopping || !latestState.id || !activeStages.has(latestState.stage)) return;
  stopping = true;
  stopButton.disabled = true;
  stopButton.textContent = '正在停止…';
  const result = await request('stop', { id: latestState.id });
  stopping = false;
  if (result.issue) {
    showState(latestState);
    showNotice(result.issue);
  } else {
    showState(result.state);
  }
});

codexButton.addEventListener('click', async () => {
  const result = await request('open-codex', { id: activeReport });
  if (result.issue) showNotice(result.issue);
  else showState(result.state);
});

keepAliveToggle.addEventListener('click', async () => {
  if (!activeReport || changingKeepAlive) return;
  const route = isKeepingAlive(latestState.keepAlive) ? 'keep-alive-stop' : 'keep-alive-start';
  changingKeepAlive = keepAliveToggle.disabled = true;
  const result = await request(route, { id: activeReport, interval: Number(keepAliveInterval.value) });
  changingKeepAlive = false;
  if (result.issue) {
    updateKeepAlive(latestState.keepAlive);
    showNotice(result.issue);
  } else showState(result.state);
});
window.addEventListener('pagehide', () => {
  if (activeReport && isKeepingAlive(latestState.keepAlive)) void request('keep-alive-stop', { id: activeReport }, 'json', true);
});

reportButton.addEventListener('click', async () => {
  const result = await request('report', { id: activeReport });
  if (result.issue) showNotice(result.issue);
});

downloadButton.addEventListener('click', async () => {
  const id = activeReport;
  downloadButton.disabled = true;
  if (desktop) {
    desktop.postMessage(`save:${id}`);
    return;
  }
  const result = await request('download', { id }, 'blob');
  downloadButton.disabled = busy;
  if (result.issue) return showNotice(result.issue);
  const url = URL.createObjectURL(result.blob);
  const download = document.createElement('a');
  download.href = url;
  download.download = `Reviewer-Owl-${id}.html`;
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
});

startButton.disabled = true;
switchEngine();
readState().finally(() => { if (!busy) startButton.disabled = false; });
