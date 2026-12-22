"""Read PDF text locally and check like pressure fields within and across documents."""

import json
from decimal import Decimal
from itertools import combinations
from pathlib import Path
import re
import sys

import pypdfium2 as pdfium


TAG = re.compile(r'(?<![\w-])([A-Z0-9]{2,6})\s*-\s*([A-Z]{1,5})\s*-\s*(\d{3,10})(?!\d)', re.I)
FIELDS = {
    'set pressure': '設定壓力', 'operating pressure': '操作壓力',
    'design pressure': '設計壓力', 'test pressure': '試驗壓力',
    'actual set pressure': '實測設定壓力', 'maximum allowable working pressure': '最高許用工作壓力',
    'back pressure': '背壓',
}
LABEL = re.compile(r'\b(' + '|'.join(sorted(map(re.escape, FIELDS), key=len, reverse=True)) + r')\b', re.I)
MEASURE = re.compile(r'(?<![\d.,])(?P<number>[-+]?\d+(?:[.,]\d+)?)\s*(?P<unit>kgf?\s*/\s*cm[²2]|m?pa|kpa|psi|bar)(?:\s*-?\s*(?P<reference>[ga]))?(?![A-Za-z0-9])', re.I)
TO_BAR = {'bar': Decimal('1'), 'pa': Decimal('.00001'), 'kpa': Decimal('.01'),
          'mpa': Decimal('10'), 'psi': Decimal('.0689475729'), 'kg/cm2': Decimal('.980665'),
          'kgf/cm2': Decimal('.980665')}


def location(textpage, page_size, phrases):
    w, h = page_size
    boxes = []
    for phrase in phrases:
        search = textpage.search(phrase)
        match = search.get_next()
        if match is None or search.get_next() is not None:
            continue
        start, count = match
        points = [textpage.get_charbox(i) for i in range(start, start + count)]
        box = [max(0, min(p[0] for p in points) / w - .003),
               max(0, 1 - max(p[3] for p in points) / h - .002),
               min(1, max(p[2] for p in points) / w + .003),
               min(1, 1 - min(p[1] for p in points) / h + .002)]
        if box[0] < box[2] and box[1] < box[3]:
            boxes.append(box)
    if len(boxes) < 2:
        return {}
    left, top = (min(box[index] for box in boxes) for index in (0, 1))
    right, bottom = (max(box[index] for box in boxes) for index in (2, 3))
    if bottom - top > .18:
        return {}
    return {'regions': [[max(0, left - .015), max(0, top - .012),
                         min(1, right + .015), min(1, bottom + .012)]], 'highlights': boxes}


def observations(textpage, size, text):
    tags = {'-'.join(match.groups()).upper() for match in TAG.finditer(text)}
    if len(tags) != 1:
        return tags, []
    tag = next(iter(tags))
    found = []
    for line in text.splitlines():
        for label in LABEL.finditer(line):
            tail = line[label.end():]
            next_label = LABEL.search(tail)
            if next_label is not None:
                tail = tail[:next_label.start()]
            match = MEASURE.search(tail, 0, min(len(tail), 65))
            if match is None:
                continue
            raw_unit = re.sub(r'\s+', '', match['unit'].lower().replace('²', '2'))
            number_text = match['number'].replace(',', '.')
            number = Decimal(number_text)
            per_unit = TO_BAR[raw_unit]
            resolution = Decimal(1).scaleb(number.as_tuple().exponent) * per_unit
            field = label[0].casefold()
            found.append({'tag': tag, 'field': field, 'fieldName': FIELDS[field],
                          'value': match[0].strip(), 'unit': raw_unit, 'basis': (match['reference'] or '').lower(),
                          'bar': str(number * per_unit), 'resolution': str(resolution),
                          **location(textpage, size, (label[0], match[0].strip()))})
    return tags, found


def read_inputs(request):
    sources, by_role = [], {'target': [], 'reference': []}
    readable = pages = 0
    for role, prefix in (('target', 'T'), ('reference', 'R')):
        for index, selected in enumerate(request[role + 's'], 1):
            file = Path(selected)
            if not file.is_file() or file.suffix.lower() != '.pdf':
                raise ValueError('DeepSeek mode requires individual PDF files.')
            source = f'{prefix}{index}'
            tags = set()
            with pdfium.PdfDocument(str(file)) as doc:
                for number, page in enumerate(doc, 1):
                    pages += 1
                    try:
                        textpage = page.get_textpage()
                        text = textpage.get_text_range()
                        if not text.strip():
                            continue
                        readable += 1
                        page_tags, fields = observations(textpage, page.get_size(), text)
                        tags.update(page_tags)
                        by_role[role].extend({**row, 'source': source, 'page': number} for row in fields)
                    finally:
                        page.close()
            sources.append({'id': source, 'role': role, 'label': source, 'path': str(file), 'items': sorted(tags),
                            'inventory_complete': False})
    return sources, by_role, readable, pages


def pressure_delta(first, second):
    delta = Decimal(first['bar']) - Decimal(second['bar'])
    rounding = max(Decimal(first['resolution']), Decimal(second['resolution'])) / 2 if first['unit'] != second['unit'] else 0
    return delta, abs(delta) > rounding


def compare(targets, references):
    by_key = {}
    for ref in references:
        by_key.setdefault((ref['tag'], ref['field'], ref['basis']), []).append(ref)
    output, seen = [], set()
    for target in targets:
        key = (target['tag'], target['field'], target['basis'])
        for ref in by_key.get(key, []):
            identity = (key, target['source'], target['value'], ref['source'], ref['value'])
            if identity in seen:
                continue
            seen.add(identity)
            delta, different = pressure_delta(target, ref)
            output.append({'id': f'C{len(output) + 1}', 'target': target, 'reference': ref,
                           'different': different, 'direction': 'higher' if delta > 0 else 'lower'})
    return output


def check_documents(rows):
    groups = {}
    for row in rows:
        if row['basis']:
            key = (row['source'], row['tag'], row['field'], row['basis'])
            group = groups.setdefault(key, {'count': 0, 'values': {}})
            group['count'] += 1
            group['values'].setdefault((row['unit'], Decimal(row['bar'])), row)

    checked_tags, differences = set(), []
    for group in groups.values():
        if group['count'] < 2:
            continue
        rows = list(group['values'].values())
        checked_tags.add(rows[0]['tag'])
        for first, second in combinations(rows, 2):
            if pressure_delta(first, second)[1]:
                differences.append({'first': first, 'second': second})
    return {'checked_tags': sorted(checked_tags), 'differences': differences}


if __name__ == '__main__':
    try:
        request = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
        sources, fields, readable, pages = read_inputs(request)
        result = {'sources': sources, 'readable': readable, 'pages': pages,
                  'field_counts': {role: len(rows) for role, rows in fields.items()},
                  'document_checks': {role: check_documents(rows) for role, rows in fields.items()},
                  'comparisons': compare(fields['target'], fields['reference'])}
        Path(sys.argv[2]).write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
    except (OSError, ValueError, pdfium.PdfiumError) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
