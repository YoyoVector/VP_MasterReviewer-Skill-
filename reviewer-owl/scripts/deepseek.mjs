const origin = 'https://api.deepseek.com';
const defaultModel = 'deepseek-flash';
const efforts = ['none', 'low', 'high', 'max'];

export class DeepSeekError extends Error {
  constructor(title, detail) {
    super(title);
    this.notice = { title, detail };
  }
}

export function checkDeepSeekKey(key) {
  if (typeof key !== 'string' || !/^[!-~]{8,512}$/u.test(key)) {
    throw new DeepSeekError('請輸入 DeepSeek API 金鑰', '可在啟動器的遮蔽欄位輸入並驗證。');
  }
}

async function request(endpoint, key, body, send, signal) {
  checkDeepSeekKey(key);
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), body ? 120000 : 12000).unref();
  let response;
  try {
    response = await send(`${origin}${endpoint}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
      redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        throw new DeepSeekError('DeepSeek 金鑰驗證失敗', '請在本機重新輸入有效的 DeepSeek 金鑰。');
      }
      throw new DeepSeekError(`DeepSeek 回應 HTTP ${response.status}`, '請檢查帳戶可用量或稍候重試。');
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 512 * 1024) throw new Error('Unexpected response length');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof DeepSeekError) throw error;
    throw new DeepSeekError('DeepSeek 連線未完成', '請確認可連線到 api.deepseek.com，再重新嘗試。');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export async function listDeepSeekModels(key, send = fetch) {
  const result = await request('/models', key, undefined, send);
  if (!Array.isArray(result.data)) throw new DeepSeekError('無法讀取 DeepSeek 模型', '請稍候重新同步。');
  const models = result.data.filter((item) => typeof item.id === 'string' && item.id.startsWith('deepseek-')
    && (!item.input_modalities || item.input_modalities.includes('text'))).map((item) => ({
    model: item.id,
    label: typeof item.name === 'string' ? item.name : item.id,
    isDefault: item.id === defaultModel,
    defaultEffort: 'none',
    efforts: item.effort?.supported_levels ? ['none', ...efforts.slice(1).filter((level) => item.effort.supported_levels.includes(level))] : efforts,
  }));
  if (!models.length) throw new DeepSeekError('未取得 DeepSeek 文字模型', '請確認帳戶可使用 Chat Completions。');
  return models;
}

export async function reviewPressureDifferences(scan, { key, model, effort, signal }, send = fetch) {
  const differences = scan.comparisons.filter((pair) => pair.different);
  if (!differences.length) return new Map();

  // Only the derived relationship is sent. The verified values, documents, tags,
  // source locations and complete inventory stay in the local report specification.
  const checks = differences.slice(0, 32).map(({ id, target, direction }) => ({ id, field: target.field, target: direction }));
  const reasoning_effort = effort || 'none';
  const result = await request('/chat/completions', key, {
    model: model || defaultModel, reasoning_effort, max_tokens: 4096, response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: 'Suggest one concrete next check for each pressure difference. Use plain Taiwanese Traditional Chinese and say which field or condition to check. Avoid formal filler such as 宜釐清 or 據以核認. Only use the supplied field and direction. Do not invent limits, data, requirements or locations. Return {"checks":[{"id":"C1","verification":"一句白話查核建議"}]}. Omit steps you cannot substantiate.' },
      { role: 'user', content: JSON.stringify(checks) },
    ],
  }, send, signal);
  const choice = result.choices?.[0];
  let draft;
  try {
    if (choice?.finish_reason === 'stop') draft = JSON.parse(choice.message.content);
  } catch { /* Invalid or truncated analysis stays out of the report. */ }
  if (!Array.isArray(draft?.checks)) throw new DeepSeekError('DeepSeek 回應未完成', '本機比對資料已保留。可降低推理強度後重試。');
  const requested = new Set(checks.map(({ id }) => id));
  return new Map(draft.checks.filter((item) => requested.has(item?.id) && typeof item.verification === 'string')
    .map(({ id, verification }) => [id, verification.slice(0, 220)]));
}

function pressureEvidence(...rows) {
  return rows.filter((row) => row.regions).map((row) => ({
    source: row.source, page: row.page, caption: `${row.tag} · ${row.fieldName}`, regions: row.regions, highlights: row.highlights,
  }));
}

function pressureLocation({ source, page, fieldName }) {
  return `${source} p. ${page} · ${fieldName}`;
}

function documentPressureIssue({ first, second }, index, track) {
  const isTarget = track === 'target';
  const { tag, fieldName } = first;
  const evidence = pressureEvidence(first, second);
  const secondPage = first.page === second.page ? '同一頁也寫' : `第 ${second.page} 頁寫`;
  const issue = `${tag} 的${fieldName}在第 ${first.page} 頁寫 ${first.value}，${secondPage} ${second.value}。`;
  const action = '先確認這兩筆是否用在同一個條件。如果條件相同，請確認正確值並修正文件。';
  return {
    id: `pressure-${track}-${index + 1}`, title: `${tag} 的${fieldName}有兩個不同值`, track,
    classification: isTarget ? 'clarification-required' : 'internal-note', affected_items: [tag],
    target_location: pressureLocation(first),
    ...(first.page !== second.page && { reference_location: pressureLocation(second) }),
    finding: { issue, next_step: isTarget ? action : `請文件負責人核對。${action}` },
    evidence,
    ...(evidence.length < 2 && { evidence_limit: '已從 PDF 文字讀到兩筆資料，但至少有一筆無法在頁面上框出確切位置。' }),
    ...(isTarget && {
      comment: `This document lists two values for the ${first.field} of ${tag}: ${first.value} (p. ${first.page}) and ${second.value} (p. ${second.page}). Please confirm whether they apply to the same conditions. If so, confirm the correct value and update the document.`,
      comment_zh: `本文件中，${issue}${action}`,
      comment_references: [],
      comment_placement: { source: first.source, page: first.page },
    }),
  };
}

export function pressureComparisonIssue({ id, target, reference, different }, advice) {
  const evidence = pressureEvidence(target, reference);
  return {
    id: `pressure-${id.toLowerCase()}`, title: `${target.tag} 的${target.fieldName}${different ? '對不上' : '相符'}`,
    classification: different ? 'clarification-required' : 'no-issue', track: 'main', affected_items: [target.tag],
    target_location: pressureLocation(target),
    reference_location: pressureLocation(reference),
    finding: {
      issue: `受審文件第 ${target.page} 頁寫 ${target.value}，參考文件第 ${reference.page} 頁寫 ${reference.value}。${different ? '換成同一單位後，兩個值仍不同。' : '按同一單位比較，兩個值相符。'}`,
      ...(different && { next_step: '請廠商確認應使用哪個值，說明依據，並修正相關頁面。' }),
    },
    evidence,
    ...(evidence.length < 2 && { evidence_limit: '已從 PDF 文字讀到欄位和頁碼，但至少有一處無法框出確切位置。' }),
    ...(different && {
      comment: `Page ${target.page} of this document lists ${target.value} for the ${target.field} of ${target.tag}. [[${reference.source}]] (p. ${reference.page}) lists ${reference.value}. Please confirm the correct value and unit and update the affected records.`,
      comment_zh: `本文件第 ${target.page} 頁寫 ${target.tag} 的${target.fieldName}是 ${target.value}，[[${reference.source}]] 第 ${reference.page} 頁寫 ${reference.value}。請確認正確的數值和單位，並修正相關頁面。`,
      comment_references: [reference.source],
      comment_placement: { source: target.source, page: target.page },
    }),
    ...(advice && { lesson: `DeepSeek 查核建議 · ${advice}` }),
  };
}

export function deepseekReport(scan, advice) {
  const { target: targetChecks, reference: referenceChecks } = scan.document_checks;
  const coverage = new Map(targetChecks.checked_tags.map((tag) => [tag, new Set()]));
  for (const { target, reference } of scan.comparisons) {
    if (!coverage.has(target.tag)) coverage.set(target.tag, new Set());
    coverage.get(target.tag).add(reference.source);
  }
  const issues = scan.comparisons.map((pair) => pressureComparisonIssue(pair, advice.get(pair.id)));
  const targetIssues = targetChecks.differences.map((pair, index) => documentPressureIssue(pair, index, 'target'));
  const referenceIssues = referenceChecks.differences.map((pair, index) => documentPressureIssue(pair, index, 'reference'));
  const comparison = scan.sources.some(({ role }) => role === 'reference')
    ? `跨文件核對 ${issues.length} 組壓力欄位，其中 ${issues.filter(({ classification }) => classification !== 'no-issue').length} 組數值不同。`
    : '本次未提供參考文件。';
  const summary = [
    `本機掃描 ${scan.pages} 頁，其中 ${scan.readable} 頁有可讀文字。${comparison}`,
    `受審文件內核對 ${targetChecks.checked_tags.length} 個有重複壓力欄位的 Tag，發現 ${targetIssues.length} 項待確認。`,
    `參考文件內核對 ${referenceChecks.checked_tags.length} 個有重複壓力欄位的 Tag，發現 ${referenceIssues.length} 項待確認。`,
    '掃描圖像和其他欄位需另行檢查。',
  ].join('\n');
  return {
    title: '設備壓力欄位審查', document: 'DeepSeek API · 本機取證', identifier_label: '設備 Tag',
    summary,
    sources: scan.sources, review_coverage: [...coverage].map(([item, references]) => ({ item, references: [...references] })),
    issues: [...issues, ...targetIssues, ...referenceIssues],
  };
}
