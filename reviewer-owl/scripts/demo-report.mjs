import { deepseekReport } from './deepseek.mjs';

export function demoReport(scan) {
  const report = deepseekReport(scan, new Map());
  const branches = deepseekReport({ ...scan, comparisons: scan.reference_checks }, new Map()).issues
    .map((issue, index) => {
      const { target, reference } = scan.reference_checks[index];
      return {
        ...issue,
        title: `${target.tag} · 兩份參考資料有差異`,
        track: 'reference',
        finding: {
          confirmed: `供應商資料表列 ${target.value}，專案資料表列 ${reference.value}。`,
          issue: '請確認供應商資料表採用的設定壓力及版次。',
        },
      };
    });

  const mismatches = scan.comparisons.filter(({ target, reference, different }) =>
    different && target.field === 'set pressure' && reference.source === 'R1');
  const ids = new Set(mismatches.map(({ id }) => `pressure-${id.toLowerCase()}`));
  const findings = report.issues.filter(({ id }) => ids.has(id));
  if (findings.length < 2) throw new Error('Expected at least two fictional set-pressure mismatches.');
  const [first] = findings;
  const tags = findings.flatMap((issue) => issue.affected_items);
  const englishValues = mismatches.map(({ target, reference }) => `${target.tag} (${target.value} vs. ${reference.value})`);
  const chineseValues = mismatches.map(({ target, reference }) => `${target.tag}（實錄 ${target.value}，規定 ${reference.value}）`);
  const combined = {
    ...first,
    title: '設定壓力未符合專案資料表',
    classification: 'non-compliance',
    affected_items: tags,
    target_location: findings.map((issue) => issue.target_location).join('；'),
    reference_location: findings.map((issue) => issue.reference_location).join('；'),
    finding: { confirmed: chineseValues.join('；'), issue: '專案資料表要求設定壓力與規定值一致。' },
    related_findings: branches.filter((issue) => issue.affected_items.some((tag) => tags.includes(tag))).map(({ id }) => id),
    evidence: findings.flatMap((issue) => issue.evidence),
    comment: `Correct the set pressure records for ${englishValues.join(', ')} to match the project datasheet and provide the updated test certificate.`,
    comment_zh: `請依專案資料表修正設定壓力 ${chineseValues.join('、')}，並補交更新後的試驗證書。`,
    comment_placement: { ...first.comment_placement, general_for: `${tags.length} tags` },
  };
  const vendor = scan.sources.find(({ id }) => id === 'R2');
  return {
    ...report,
    title: 'Reviewer Owl · 開發者測試報告',
    document: 'DEMO · 虛構設備文件',
    summary: `本機生成三份虛構 PDF，實際讀取 ${scan.readable} / ${scan.pages} 頁文字，完成 ${scan.comparisons.length} 組壓力比對。供應商資料表的掃描附件未列入完整盤點。`,
    item_types: Object.fromEntries(scan.sources.flatMap(({ items }) => items.map((tag) => [tag, tag.split('-')[1]]))),
    issues: [
      combined,
      ...report.issues.filter(({ id }) => !ids.has(id)),
      ...branches,
      {
        id: 'demo-scanned-appendix', title: '掃描附件待核對', track: 'reference', classification: 'internal-note',
        identifier_label: '附件', affected_items: ['掃描附件'],
        target_location: 'R2 掃描附件',
        reference_location: `R2 p. ${vendor.items.length + 1}`,
        finding: { issue: '附件只有影像。待人工讀取後，再將其中的 Tag 加入盤點。' },
      },
    ],
  };
}
