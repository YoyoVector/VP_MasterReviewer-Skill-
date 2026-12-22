import { deepseekReport, pressureComparisonIssue } from './deepseek.mjs';

export function demoReport(scan) {
  const report = deepseekReport(scan, new Map());
  const branches = scan.reference_checks.map((pair) => ({
    ...pressureComparisonIssue(pair),
    title: `${pair.target.tag} · 兩份參考資料有差異`,
    track: 'reference',
    finding: {
      issue: `供應商資料表寫 ${pair.target.value}，專案資料表寫 ${pair.reference.value}。`,
      next_step: '請確認供應商採用哪個設定壓力和哪一版資料表。',
    },
  }));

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
    finding: {
      issue: `兩筆證書上的設定壓力和專案資料表不同。${chineseValues.join('、')}。`,
      next_step: '請廠商修正設定壓力紀錄，並補交更新的試驗證書。',
    },
    related_findings: branches.filter((issue) => issue.affected_items.some((tag) => tags.includes(tag))).map(({ id }) => id),
    evidence: findings.flatMap((issue) => issue.evidence),
    comment: `Correct the set pressure records for ${englishValues.join(', ')} to match the project datasheet and provide the updated test certificate.`,
    comment_zh: `請依專案資料表修正設定壓力 ${chineseValues.join('、')}，並補交更新後的試驗證書。`,
    comment_placement: { ...first.comment_placement, general_for: `${tags.length} tags` },
  };
  return {
    ...report,
    title: 'Reviewer Owl · 開發者測試報告',
    document: 'DEMO · 虛構設備文件',
    summary: `${report.summary}另核對兩份參考資料的設定壓力，供應商資料表的掃描附件仍待確認。`,
    item_types: Object.fromEntries(scan.sources.flatMap(({ items }) => items.map((tag) => [tag, tag.split('-')[1]]))),
    issues: [
      combined,
      ...report.issues.filter(({ id }) => !ids.has(id)),
      ...branches,
      {
        id: 'demo-scanned-appendix', title: '掃描附件待核對', track: 'reference', classification: 'internal-note',
        identifier_label: '附件', affected_items: ['掃描附件'],
        target_location: `R2 p. ${scan.vendor_appendix_page} · 掃描附件`,
        finding: { issue: '這頁只有影像，文字工具讀不到 Tag。', next_step: '請人工查看這一頁，把看得到的 Tag 補進清單。' },
      },
    ],
  };
}
