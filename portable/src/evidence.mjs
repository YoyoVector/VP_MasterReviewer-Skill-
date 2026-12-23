import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, basename, extname } from 'node:path';
import { Issue, readJson, run, saveJson } from './runtime.mjs';

const fieldPatterns = {
  '設備識別碼': /\b(?:equipment\s+tag|tag(?:\s+no\.)?|serial\s+number|model)\b|設備編號|位號|型號/iu,
  '版次與日期': /\b(?:rev(?:ision)?|date|issued|approved)\b|版次|日期|簽核/iu,
  '壓力': /\b(?:pressure|kpa|mpa|psig|barg)\b|壓力|千帕/iu,
  '溫度與流量': /\b(?:temperature|flow|capacity)\b|溫度|流量/iu,
  '材質': /\b(?:material|alloy|steel|heat\s+no)\b|材質|爐號/iu,
  '試驗與允收': /\b(?:test|acceptance|criteria|result|passed|failed)\b|試驗|測試|允收|合格/iu,
  '規範與要求': /\b(?:requirement|standard|specification)\b|規範|要求/iu,
};

export const tools = [
  { type: 'function', name: 'owl_inventory', description: '查看本次文件來源代號、頁數、可讀範圍與各頁欄位類型。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { type: 'function', name: 'owl_find_evidence', description: '依實際欄位或 Tag 搜尋本機文件。只回傳必要短證據與證據 ID。page 為 0 時搜該文件所有頁。',
    inputSchema: { type: 'object', additionalProperties: false, required: ['source', 'term', 'page'], properties: {
      source: { type: 'string' }, term: { type: 'string' }, page: { type: 'integer' },
    } } },
];

const textLimit = 2400;
const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const count = (ranges) => ranges.reduce((sum, [start, end]) => sum + end - start, 0);

function merge(ranges, next) {
  const result = [];
  for (const [start, end] of [...ranges, next].sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else result.push([start, end]);
  }
  return result;
}

async function fingerprint(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function selectedFiles(target, references) {
  if (!Array.isArray(target) || !target.length || !Array.isArray(references) || target.length + references.length > 36) {
    throw new Issue('請選擇至少一份受審 PDF，整批上限 36 份。');
  }
  const result = [];
  const seen = new Set();
  for (const [values, role, prefix] of [[target, 'target', 'T'], [references, 'reference', 'R']]) {
    for (const [index, value] of values.entries()) {
      if (typeof value !== 'string' || !isAbsolute(value) || value.startsWith('\\\\') || extname(value).toLowerCase() !== '.pdf') {
        throw new Issue('請使用本機 PDF 的絕對路徑。');
      }
      const info = await realpath(value).then(async (path) => ({ path, file: await stat(path) })).catch(() => null);
      if (!info?.file.isFile() || info.path.startsWith('\\\\')) throw new Issue('其中一份 PDF 無法在本機開啟。');
      const key = info.path.toLowerCase();
      if (seen.has(key)) throw new Issue('同一份 PDF 只需要選一次。');
      seen.add(key);
      result.push({ id: `${prefix}${index + 1}`, role, path: info.path, label: basename(info.path) });
    }
  }
  return result;
}

export async function indexSources(sources, { directory, python, script, ocrScript, powershell, signal, onPage }) {
  for (const [index, source] of sources.entries()) {
    signal?.throwIfAborted();
    const output = join(directory, `${source.id}-index.json`);
    const args = ['-I', '-B', script, 'index', source.path, output];
    if (powershell) args.push('--powershell', powershell, '--ocr-script', ocrScript);
    try { await run(python, args, { signal, timeout: 300_000 }); }
    catch (error) { signal?.throwIfAborted(); throw new Issue(`${source.id} 無法讀取。請確認 PDF 可開啟且未加密。`); }
    const indexed = await readJson(output);
    source.fingerprint = indexed.fingerprint;
    source.pageCount = indexed.pages.length;
    source.unreadable = indexed.pages.flatMap(({ kind }, i) => kind === 'unreadable' ? [i + 1] : []);
    onPage?.(index + 1, sources.length);
  }
}

export async function verifySources(sources, signal) {
  for (const source of sources) {
    signal?.throwIfAborted();
    if (!source.fingerprint || await fingerprint(source.path).catch(() => '') !== source.fingerprint) {
      throw new Issue(`${source.id} 的原檔已移動或變更。請選取目前的文件重新審查。`, 409);
    }
  }
}

export async function evidenceSession(job, { directory, ledgerDir, python, script, signal }) {
  const data = new Map();
  for (const source of job.sources) {
    const index = await readJson(join(directory, `${source.id}-index.json`));
    if (index.fingerprint !== source.fingerprint) throw new Issue('本機取證索引與原文件不符，請重新審查。');
    data.set(source.id, { ...source, pages: index.pages, total: index.pages.reduce((n, page) => n + page.text.length, 0) });
  }
  const evidenceFile = join(directory, 'evidence.json');
  const records = await readJson(evidenceFile, []);
  let chain = Promise.resolve();

  async function find(args) {
    const source = data.get(args?.source);
    const term = typeof args?.term === 'string' ? args.term.trim() : '';
    const pageNumber = args?.page;
    if (!source || !/^[\p{L}\p{N}][\p{L}\p{N}\p{M}\p{Zs}./()_:%+-]{1,63}$/u.test(term)
      || !Number.isInteger(pageNumber) || pageNumber < 0 || pageNumber > source.pages.length) {
      return { error: '請使用清單中的來源代號、有效頁碼和簡短欄位名稱或 Tag。' };
    }
    const path = join(ledgerDir, `${source.fingerprint}.json`);
    const indexDigest = createHash('sha256').update(JSON.stringify(source.pages)).digest('hex');
    const stored = await readJson(path, { indexDigest, ranges: {} });
    if (stored.indexDigest !== indexDigest) {
      return { source: source.id, results: [], limited: true, note: '取證文字與先前記錄的版本不同。此來源需要人工核對。' };
    }
    const disclosed = stored.ranges;
    let total = Object.values(disclosed).reduce((sum, ranges) => sum + count(ranges), 0);
    const maxDoc = Math.min(textLimit, Math.floor(source.total * .38));
    const results = [];
    let clipped = false;
    for (const [index, page] of source.pages.entries()) {
      if (pageNumber && pageNumber !== index + 1) continue;
      const maxPage = Math.min(450, Math.floor(page.text.length * .52));
      let ranges = disclosed[index] ?? [];
      for (const match of page.text.matchAll(new RegExp(escaped(term), 'giu'))) {
        if (results.length >= 6) { clipped = true; break; }
        const startLine = Math.max(page.text.lastIndexOf('\n', match.index - 1) + 1, match.index - 16);
        const endLine = page.text.indexOf('\n', match.index);
        const end = Math.min(endLine === -1 ? page.text.length : endLine, match.index + match[0].length + 45);
        const next = merge(ranges, [startLine, end]);
        const extra = count(next) - count(ranges);
        if (count(next) > maxPage || total + extra > maxDoc) { clipped = true; continue; }
        ranges = next;
        total += extra;
        disclosed[index] = ranges;
        const known = records.find((entry) => entry.source === source.id && entry.page === index + 1
          && entry.start === startLine && entry.end === end);
        const result = known ?? { id: `E${records.length + 1}`, source: source.id, page: index + 1, kind: page.kind,
          start: startLine, end, excerpt: page.text.slice(startLine, end).trim() };
        if (!known) records.push(result);
        if (!results.some(({ id }) => id === result.id)) {
          const { id, page: p, excerpt, kind } = result;
          results.push({ id, page: p, excerpt, kind });
        }
      }
      if (results.length >= 6) break;
    }
    // Record the cumulative disclosure before returning any text to Codex.
    if (results.length) {
      await saveJson(path, stored);
      await saveJson(evidenceFile, records);
    }
    return { source: source.id, results, limited: clipped,
      note: '搜尋未命中或受取證上限限制時，將該項標成需要人工確認。' };
  }

  return {
    records,
    inventory() {
      return [...data.values()].map(({ id, role, pages }) => ({ source: id, role, pages: pages.length,
        unreadable: pages.flatMap((page, i) => page.kind === 'unreadable' ? [i + 1] : []),
        fields: pages.slice(0, 80).map((page, i) => ({ page: i + 1, kind: page.kind,
          labels: Object.entries(fieldPatterns).filter(([, pattern]) => pattern.test(page.text)).map(([label]) => label) })),
      }));
    },
    search(args) {
      const result = chain.then(() => { signal?.throwIfAborted(); return find(args); });
      chain = result.catch(() => {});
      return result;
    },
    async crop(evidence) {
      if (evidence.kind !== 'text') return null;
      const source = data.get(evidence.source);
      const page = source.pages[evidence.page - 1];
      const points = (offset) => Array.from(page.text.slice(0, offset)).length;
      const geometry = JSON.parse(await run(python, ['-I', '-B', script, 'bounds', source.path, String(evidence.page),
        String(points(evidence.start)), String(points(evidence.end))], { signal, timeout: 20_000 }));
      if (!geometry) return null;
      return { source: evidence.source, page: evidence.page, caption: evidence.excerpt,
        regions: [geometry.region], highlights: [geometry.highlight] };
    },
  };
}
