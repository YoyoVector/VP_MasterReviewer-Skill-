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
      { role: 'system', content: 'Suggest brief verification steps for already detected engineering pressure differences. Only use the supplied field and direction. Do not invent limits, data, requirements or document locations. Return JSON of the form {"checks":[{"id":"C1","verification":"繁體中文，一句簡短的查核建議"}]}. Omit steps you cannot substantiate.' },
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

export function deepseekReport(scan, advice) {
  const coverage = new Map();
  const issues = scan.comparisons.map(({ id, target, reference, different }) => {
    if (!coverage.has(target.tag)) coverage.set(target.tag, new Set());
    coverage.get(target.tag).add(reference.source);
    const evidence = [target, reference].filter((row) => row.regions).map((row) => ({
      source: row.source, page: row.page, caption: `${row.tag} · ${row.fieldName}`, regions: row.regions, highlights: row.highlights,
    }));
    return {
      id: `pressure-${id.toLowerCase()}`, title: `${target.tag} · ${target.fieldName}`,
      classification: different ? 'clarification-required' : 'no-issue', track: 'main', affected_items: [target.tag],
      target_location: `${target.source} p. ${target.page} · ${target.fieldName}`,
      reference_location: `${reference.source} p. ${reference.page} · ${reference.fieldName}`,
      finding: {
        confirmed: `受審文件 ${target.value}，比對資料 ${reference.value}。`,
        issue: different ? '同名壓力欄位換算後數值有差異，需確認適用值及設計依據。' : '已檢查這兩個同名壓力欄位的數值。',
      },
      evidence,
      ...(evidence.length < 2 && { evidence_limit: '已擷取欄位與頁碼。至少一個來源的欄位座標未能唯一定位。' }),
      ...(different && {
        comment: `Your report (p. ${target.page}) lists ${target.value} for the ${target.field} of ${target.tag}. The reference file (p. ${reference.page}) lists ${reference.value}. Please confirm the correct value and unit and update the affected records.`,
        comment_zh: `你們的報告第 ${target.page} 頁寫 ${target.tag} 的${target.fieldName}為 ${target.value}，參考文件第 ${reference.page} 頁寫 ${reference.value}。請確認哪個數值和單位正確，並修正相關頁面。`,
        comment_references: [reference.source],
        comment_placement: { source: target.source, page: target.page },
      }),
      ...(advice.has(id) && { lesson: `DeepSeek 查核建議 · ${advice.get(id)}` }),
    };
  });
  return {
    title: '設備壓力 · 欄位比對', document: 'DeepSeek API · 本機取證', identifier_label: '設備 Tag',
    summary: `本機掃描 ${scan.pages} 頁，其中 ${scan.readable} 頁可讀文字。比對 ${issues.length} 組同 Tag、同欄位與同壓力基準的資料。未能定位的欄位、掃描圖像與其他技術條件尚未核對。`,
    sources: scan.sources, review_coverage: [...coverage].map(([item, references]) => ({ item, references: [...references] })), issues,
  };
}
