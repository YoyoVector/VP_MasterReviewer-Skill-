"""Inspect and crop local PDFs, or render an offline review from supplied findings."""

import argparse
import base64
from contextlib import ExitStack, closing
from hashlib import sha256
from html import escape
from io import BytesIO
import json
from pathlib import Path
import re
from string import Template
import sys
from tempfile import NamedTemporaryFile

import pypdfium2 as pdfium
from PIL import Image, ImageDraw


ASSET = Path(__file__).resolve().parents[1] / 'assets' / 'report.html'
LOGO = ASSET.with_name('logo.png')
CLASSIFICATIONS = {'non-compliance', 'clarification-required', 'internal-note', 'no-issue'}
VENDOR_ACTION = {'non-compliance', 'clarification-required'}
TRACKS = {'main': '比對問題', 'target': '受審文件本身的問題', 'reference': '參考文件本身的問題'}
TRACK_DEFINITIONS = {
    'main': '受審文件與參考資料或指定要求對不上。',
    'target': '受審文件本身有缺項、寫錯或前後矛盾。',
    'reference': '參考文件本身有缺項、寫錯，或參考資料彼此矛盾。',
}
SOURCE_ROLES = {'target': '受審文件', 'reference': '參考文件'}
COMMENT_SOURCE = re.compile(r'\[\[([\w-]+)\]\]', re.ASCII)
HIGHLIGHT_COLOR = '#c62828'


def report_crest():
    if not LOGO.is_file():
        return ''
    data = base64.b64encode(LOGO.read_bytes()).decode('ascii')
    return ('<div class="report-crest" aria-hidden="true">'
            '<span class="report-crest-spark"></span>'
            f'<img src="data:image/png;base64,{data}" alt="" width="188" height="188">'
            '</div>')


def rectangle(values):
    try:
        left, top, right, bottom = map(float, values)
    except (ValueError, TypeError) as error:
        raise ValueError('A region needs four numbers: left, top, right, bottom.') from error
    if not (0 <= left < right <= 1 and 0 <= top < bottom <= 1):
        raise ValueError('A region must have positive area within the normalized page (0 to 1).')
    return left, top, right, bottom


def cli_rectangle(value):
    try:
        return rectangle(value.split(','))
    except ValueError as error:
        raise argparse.ArgumentTypeError(str(error)) from error


def positive_limit(value):
    number = int(value)
    if not 1 <= number <= 4000:
        raise argparse.ArgumentTypeError('Use a limit between 1 and 4000.')
    return number


def pdf_page(pdf, number):
    if type(number) is not int or not 1 <= number <= len(pdf):
        raise ValueError(f'Expected a PDF page number from 1 to {len(pdf)}, got {number!r}.')
    return pdf[number - 1]


def page_numbers(selection, count):
    if not selection:
        return range(1, count + 1)
    pages = set()
    for group in selection.split(','):
        low, separator, high = group.partition('-')
        first, last = int(low), int(high if separator else low)
        if not 1 <= first <= last <= count:
            raise ValueError(f'Page selection {group!r} is outside 1–{count} or descending.')
        pages.update(range(first, last + 1))
    return sorted(pages)


def raster(page):
    return page.render(scale=min(2.45, 3200 / max(page.get_size())))


def inspect_pdf(args):
    for path in args.pdfs:
        with pdfium.PdfDocument(path) as pdf:
            numbers = page_numbers(args.pages, len(pdf))
            matches, textless = [], []
            for number in numbers:
                with ExitStack() as stack:
                    page = stack.enter_context(closing(pdf_page(pdf, number)))
                    text_page = stack.enter_context(closing(page.get_textpage()))
                    if not text_page.get_text_bounded().strip():
                        textless.append(number)
                        continue
                    bitmap = None
                    for phrase in args.find:
                        if len(matches) >= args.limit:
                            break
                        with closing(text_page.search(phrase)) as search:
                            while len(matches) < args.limit and (hit := search.get_next()):
                                if bitmap is None:
                                    bitmap = stack.enter_context(closing(raster(page)))
                                    position = bitmap.get_posconv(page)
                                boxes = (text_page.get_charbox(i) for i in range(hit[0], sum(hit)))
                                corners = [position.to_bitmap(x, y) for l, b, r, t in boxes
                                           for x, y in ((l, b), (r, t))]
                                xs, ys = zip(*corners)
                                bounds = min(xs) / bitmap.width, min(ys) / bitmap.height, max(xs) / bitmap.width, max(ys) / bitmap.height
                                matches.append({'page': number, 'query': phrase,
                                                'box': [round(max(0, min(1, value)), 4) for value in bounds]})
            print(json.dumps({'file': path.name, 'page_count': len(pdf), 'pages_checked': len(numbers),
                              'pages_without_text': textless, 'matches': matches}, ensure_ascii=False))


def extract_region(args):
    with pdfium.PdfDocument(args.pdf) as pdf, closing(pdf_page(pdf, args.page)) as page:
        with closing(raster(page)) as bitmap, closing(page.get_textpage()) as text_page:
            position = bitmap.get_posconv(page)
            left, top, right, bottom = pixel_box(args.region, (bitmap.width, bitmap.height))
            corners = [position.to_page(x, y) for x, y in ((left, top), (right, bottom))]
            xs, ys = zip(*corners)
            content = text_page.get_text_bounded(min(xs), min(ys), max(xs), max(ys)).strip()
    print(content[:args.limit])
    if len(content) > args.limit:
        print(f'[Excerpt limited to {args.limit} characters.]')


def pixel_box(bounds, size):
    return tuple(round(value * size[index % 2]) for index, value in enumerate(bounds))


def draw_highlights(image, highlights):
    draw = ImageDraw.Draw(image)
    for highlight in highlights:
        draw.rounded_rectangle(pixel_box(rectangle(highlight), image.size), radius=4, outline=HIGHLIGHT_COLOR, width=3)


def crop_page(pdf, number, regions, highlights):
    if not regions:
        raise ValueError('Provide at least one evidence region for a PDF page.')
    with closing(pdf_page(pdf, number)) as page, closing(raster(page)) as bitmap:
        image = bitmap.to_pil().convert('RGB')
    draw_highlights(image, highlights)
    crops = [image.crop(pixel_box(rectangle(region), image.size)) for region in regions]
    if any(min(crop.size) < 1 for crop in crops):
        raise ValueError('An evidence region is smaller than one rendered pixel.')
    if len(crops) == 1:
        return crops[0]
    gap = 12
    combined = Image.new('RGB', (max(crop.width for crop in crops),
                                 sum(crop.height for crop in crops) + gap * (len(crops) - 1)), '#eeeae2')
    offset = 0
    for crop in crops:
        combined.paste(crop, (0, offset))
        offset += crop.height + gap
    return combined


def crop_to_file(args):
    if args.output.suffix.lower() != '.png':
        raise ValueError('Crop output must use the .png extension.')
    with pdfium.PdfDocument(args.pdf) as pdf:
        crop_page(pdf, args.page, args.region, args.highlight).save(args.output, format='PNG')


def required(record, field):
    value = record.get(field)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f'Missing or empty text field {field!r}.')
    return value.strip()


def local_path(root, value):
    path = (root / value).resolve(strict=True)
    if not path.is_file():
        raise ValueError(f'Expected a local file: {path.name}')
    return path


def file_link(path, label, page=None):
    fragment = f'#page={page}' if page is not None else ''
    name = escape(path.name)
    return f'<a href="{escape(path.as_uri() + fragment)}" data-source-name="{name}" title="{name}" aria-haspopup="dialog" target="_blank" rel="noopener">{escape(label)}</a>'


def source_tokens(text, aliases):
    if not aliases:
        return [text]
    names = '|'.join(re.escape(name) for name in sorted(aliases, key=len, reverse=True))
    return re.split(r'(?<![A-Za-z0-9_-])(' + names + r')(?![A-Za-z0-9_-])', text)


def source_text(text, aliases):
    tokens = source_tokens(text, aliases)
    pieces = []
    for index, token in enumerate(tokens):
        if index % 2:
            path = aliases[token]
            page_match = re.match(r'\s+pp?\.\s*(\d+)\b', tokens[index + 1], re.I)
            page = int(page_match[1]) if page_match and path.suffix.lower() == '.pdf' else None
            pieces.append(file_link(path, token, page))
        else:
            pieces.append(escape(token))
    return ''.join(pieces)


def source_catalog(sources, roles, source_codes):
    files = []
    for key, (path, label) in sources.items():
        heading = f'{label} · {roles[key]}' if key in roles else label
        codes = ''.join(f'<span class="source-code">{escape(code)}</span>' for code in source_codes[key])
        files.append(f'<li>{codes}<strong>{escape(heading)}</strong>{file_link(path, path.name)}</li>')
    return f'<details class="source-catalog"><summary>文件代號與完整檔名</summary><ul>{"".join(files)}</ul></details>'


def comment_source_names(sources, roles, cited):
    rows = []
    for key, (path, _) in sources.items():
        if key not in cited and roles.get(key) != SOURCE_ROLES['reference']:
            continue
        code = escape(key)
        name = escape(path.name)
        rows.append(f'''<li>
          <span><span class="source-code">{code}</span>{file_link(path, path.name)}</span>
          <label>廠商看到的名稱 <input type="text" data-comment-source="{code}" data-file-name="{name}"
            aria-label="{code} 廠商看到的名稱" placeholder="{name}" maxlength="160" autocomplete="off"></label>
        </li>''')
    if not rows:
        return ''
    return f'''<section class="overview comment-sources" aria-labelledby="comment-sources-title">
      <h2 id="comment-sources-title">廠商意見的參考文件名稱</h2>
      <p>可填文件簡稱和版次，例如 DS rev.GG。留空時使用完整檔名。</p>
      <ul>{''.join(rows)}</ul>
      <p id="comment-source-status" role="status"></p>
    </section>'''


def validate_source_page(path, page, source, stack, pdfs):
    if path.suffix.lower() != '.pdf':
        raise ValueError('Use location for a non-PDF source.')
    if path not in pdfs:
        pdfs[path] = stack.enter_context(pdfium.PdfDocument(path))
    if type(page) is not int or not 1 <= page <= len(pdfs[path]):
        raise ValueError(f'Invalid page {page!r} for source {source}.')


def evidence_card(evidence, sources, folder, stack, pdfs):
    source = required(evidence, 'source')
    path, label = sources[source]
    caption = required(evidence, 'caption')
    page = evidence.get('page')
    if page is not None:
        validate_source_page(path, page, source, stack, pdfs)
    if 'image' in evidence:
        with Image.open(local_path(folder, required(evidence, 'image'))) as source_image:
            image = source_image.convert('RGB')
        draw_highlights(image, evidence.get('highlights', []))
    else:
        if page is None:
            raise ValueError('An evidence image or a PDF page with regions is required.')
        image = crop_page(pdfs[path], page, evidence.get('regions', []), evidence.get('highlights', []))

    location = evidence.get('location') or (f'p. {page}' if page is not None else '')
    position = ' '.join((label, location)).strip()
    alt = escape(f'{position} · {caption}')
    with BytesIO() as buffer:
        image.save(buffer, format='PNG', optimize=True)
        data = base64.b64encode(buffer.getvalue()).decode('ascii')
    width, height = image.size
    layout = 'shot large' if evidence.get('wide') else 'shot'
    return f'''<figure class="{layout}">
      <button class="shot-btn" type="button" aria-label="放大 {alt}">
        <img src="data:image/png;base64,{data}" width="{width}" height="{height}" loading="lazy" decoding="async" alt="{alt}">
      </button>
      <figcaption>{file_link(path, position, page)}{escape(caption)}</figcaption>
    </figure>'''


def affected_list(label, items, actionable):
    values = ' '.join(f'<span class="reference-code">{escape(item)}</span>' for item in items)
    heading = '受影響' if actionable else '涉及'
    return f'<div class="affected"><strong>{heading} {escape(label)}</strong>{values}</div>'


def affected_index(identifiers):
    if not identifiers:
        return ''
    rows = []
    for (label, item), issues in identifiers.items():
        links = ' '.join(f'<a href="#{key}" aria-label="問題 {number:02d}">{number:02d}</a>' for number, key in issues)
        rows.append(f'<tr><td>{escape(label)}</td><td>{escape(item)}</td><td>{links}</td></tr>')
    return f'''<details class="affected-index"><summary>受影響清單（{len(identifiers)}）</summary>
      <div class="affected-scroll"><table>
        <thead><tr><th scope="col">識別欄位</th><th scope="col">識別碼</th><th scope="col">相關問題</th></tr></thead>
        <tbody>{''.join(rows)}</tbody>
      </table></div>
    </details>'''


def inventory_count(items, complete, heading):
    if items is None:
        return '待確認'
    number = f'{"" if complete else "至少 "}{len(items)}'
    limitation = '<p>目前僅能確認下列項目。</p>' if not complete else ''
    values = ''.join(f'<li>{escape(item)}</li>' for item in sorted(items))
    contents = f'<ul class="inventory-tags">{values}</ul>' if values else '<p>此清單目前沒有項目。</p>'
    return (
        f'<button class="inventory-count" type="button" data-inventory-heading="{escape(heading)}" '
        f'aria-haspopup="dialog" aria-label="查看{escape(heading)}（{number}）">{number}</button>'
        f'<template>{limitation}{contents}</template>'
    )


def report_coverage(records, inventories, roles, label, strict):
    target_rows = [row for key, row in inventories.items() if roles.get(key) == SOURCE_ROLES['target']]
    target_items = set().union(*(items or set() for _, items, _ in target_rows))
    if not target_items:
        return ''
    if records is None:
        if strict:
            raise ValueError('Record checked target identifiers and their reference source IDs in review_coverage.')
        records = []
    if not isinstance(records, list):
        raise ValueError('review_coverage must be a list.')
    reference_tags = {key: set() for key in inventories if roles.get(key) == SOURCE_ROLES['reference']}
    checked, compared = set(), set()
    for record in records:
        if not isinstance(record, dict):
            raise ValueError('Each review_coverage entry must contain an item and references.')
        item = required(record, 'item')
        if item in checked or item not in target_items:
            raise ValueError(f'Unknown or duplicate review_coverage target identifier: {item}.')
        checked.add(item)
        refs = identifier_list(record.get('references'), 'review_coverage[].references')
        for key in refs:
            if key not in reference_tags:
                raise ValueError(f'{item}: unknown reference source {key!r} in review_coverage.')
            reference_tags[key].add(item)
            compared.add(item)

    pending = target_items - checked
    complete = all(items is not None and full for _, items, full in target_rows)
    groups = [('受審文件已盤點', target_items, complete), ('有參考資料對照', compared, True),
              ('僅受審文件核對', checked - compared, True)]
    if pending:
        groups.append(('未記錄逐項核對', pending, True))
    metrics = ''.join(f'<div><span>{title}</span>{inventory_count(items, full, title + label)}</div>'
                      for title, items, full in groups)
    sources = []
    for key, items in reference_tags.items():
        link, _, _ = inventories[key]
        sources.append(f'<tr><th scope="row">{link}</th><td>{inventory_count(items, True, key + " 已對照" + label)}</td></tr>')
    reference_breakdown = (f'<div class="overview-table coverage-table"><table><thead><tr><th scope="col">對照來源</th>'
                           f'<th scope="col">實際對照 {escape(label)}</th></tr></thead><tbody>{"".join(sources)}</tbody></table></div>') if sources else ''
    return (f'<div class="coverage-panel"><h2>審查覆蓋總覽</h2><div class="coverage-metrics">{metrics}</div>'
            f'{reference_breakdown}</div>')


INVENTORY_STATES = {
    'present': ('✓', '有列出'),
    'absent': ('−', '未列出'),
    'unknown': ('?', '待確認'),
}


def inventory_status(status):
    symbol, label = INVENTORY_STATES[status]
    return f'<span class="matrix-status {status}"><b aria-hidden="true">{symbol}</b> {label}</span>'


def inventory_matrix(unit, inventories, affected):
    headings = ''.join(
        f'<th scope="col" data-document-index="{index}"><strong>{escape(key)}</strong>{link}</th>'
        for index, (key, (link, _, _)) in enumerate(inventories.items())
    )
    items = affected.union(*(items or set() for _, items, _ in inventories.values()))
    rows = []
    for item in sorted(items):
        states = ['present' if items is not None and item in items
                  else 'absent' if items is not None and complete else 'unknown'
                  for _, items, complete in inventories.values()]
        differs = 'unknown' in states or 'absent' in states
        cells = ''.join(
            f'<td data-document-index="{index}">{inventory_status(status)}</td>'
            for index, status in enumerate(states)
        )
        badge = '<small class="matrix-affected">受影響</small>' if item in affected else ''
        rows.append((differs, f'<tr data-differs="{int(differs)}" data-affected="{int(item in affected)}">'
                              f'<th scope="row">{escape(item)}{badge}</th>{cells}</tr>'))
    entries = ''.join(row for _, row in sorted(rows, key=lambda entry: not entry[0]))
    legend = ''.join(inventory_status(status) for status in INVENTORY_STATES)
    return f'''<template id="matrix-content">
      <div class="matrix-legend">{legend}<span>待確認表示文件尚未完整盤點。</span></div>
      <div class="matrix-filters">
        <label><input type="checkbox" data-matrix-filter="differs"> 只看未列出／待確認</label>
        <label><input type="checkbox" data-matrix-filter="affected"> 只看受影響</label>
      </div>
      <p class="matrix-scroll-hint" hidden>左右捲動可查看其餘文件。</p>
      <div class="matrix-scroll" role="region" aria-label="跨文件 {escape(unit)} 對照表" tabindex="0">
        <table class="matrix-table">
          <thead><tr><th scope="col">{escape(unit)}</th>{headings}</tr></thead>
          <tbody>{entries}</tbody>
        </table>
      </div>
      <p class="matrix-empty" hidden>目前沒有符合條件的項目。</p>
    </template>'''


def matrix_count(items, complete, heading, source_label, index, affected=False):
    number = '待確認' if items is None else f'{"" if complete else "至少 "}{len(items)}'
    mode = ' data-matrix-affected' if affected else ''
    return (f'<button class="inventory-count" type="button" data-open-matrix data-matrix-document="{index}"{mode} '
            f'aria-haspopup="dialog" aria-label="比較{escape(source_label)}的{escape(heading)}（{number}）">{number}</button>')


def report_overview(identifiers, inventories, label, catalog, coverage, sources):
    affected = {item for field, item in identifiers if field == label}
    unit = 'Tag' if re.search(r'\btag\b', label, re.IGNORECASE | re.ASCII) else label
    total_heading = f'{unit} 總數'
    affected_heading = f'受影響 {unit} 數'
    rows = []
    for index, (key, (link, items, complete)) in enumerate(inventories.items()):
        source_label = sources[key][1]
        total = matrix_count(items, complete, total_heading, source_label, index)
        count = matrix_count(items & affected if items is not None else None, complete, affected_heading,
                             source_label, index, affected=True)
        rows.append(f'<tr><th scope="row">{link}</th><td>{total}</td><td class="affected-count">{count}</td></tr>')
    return f'''<section class="overview" aria-labelledby="overview-title">
      {coverage}
      <div class="overview-heading">
        <h2 id="overview-title">受影響項目</h2>
        <button class="matrix-trigger" type="button" data-open-matrix aria-haspopup="dialog">比較各文件 {escape(unit)}</button>
      </div>
      <p class="overview-caption">點數字可比較各文件。受影響數依需廠商回覆的發現統計。</p>
      <div class="overview-table"><table>
        <thead><tr><th scope="col">文件</th><th scope="col">{escape(total_heading)}</th><th scope="col">{escape(affected_heading)}</th></tr></thead>
        <tbody>{''.join(rows)}</tbody>
      </table></div>
      {inventory_matrix(unit, inventories, affected)}
      {affected_index(identifiers)}
      {catalog}
    </section>'''


def identifier_list(values, label):
    if not isinstance(values, list) or any(not isinstance(item, str) or not item.strip() for item in values):
        raise ValueError(f'{label} must be a list of exact identifiers.')
    return list(dict.fromkeys(item.strip() for item in values))


def affected_items(issue):
    values = identifier_list(issue.get('affected_items'), 'affected_items')
    if not values:
        raise ValueError('Each issue needs a non-empty affected_items list of exact identifiers.')
    return values


def comment_reference_ids(issue, sources, aliases):
    destination = issue['comment_placement']['source']
    if 'comment_references' in issue:
        ids = identifier_list(issue['comment_references'], 'comment_references')
        if any(key not in sources for key in ids):
            raise ValueError('Each comment_references entry must be a known source ID.')
    else:
        location = required(issue, 'reference_location') if 'reference_location' in issue else ''
        paths = {aliases[token] for token in source_tokens(location, aliases)[1::2]}
        ids = [key for key, (path, _) in sources.items() if path in paths]
        ids.extend(shot['source'] for shot in issue.get('evidence', []) if shot.get('source') in sources)
    for field in ('comment', 'comment_zh'):
        if field in issue:
            for key in COMMENT_SOURCE.findall(required(issue, field)):
                if key not in sources:
                    raise ValueError(f'{issue["id"]}: unknown comment source {key!r}.')
                ids.append(key)
    return list(dict.fromkeys(key for key in ids if sources[key][0] != sources[destination][0]))


def comment_names(sources, source_codes, ids):
    names = {}
    for key in ids:
        path, label = sources[key]
        for name in (*source_codes[key], label, path.name):
            normalized = name.casefold()
            names[normalized] = key if names.get(normalized, key) == key else None
    return {name: key for name, key in names.items() if key is not None}


def normalize_comment_sources(text, names, destination, chinese):
    posting_names = [re.escape(name) for name, key in names.items() if key == destination]
    posting_names.append(re.escape(f'[[{destination}]]'))
    alternatives = '|'.join(sorted(posting_names, key=len, reverse=True))
    revision = r'(?:[ \t]+rev(?:ision)?(?:\.[ \t]*|[ \t]+)[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?'
    page_pattern = r'(?<![\w-])(?:' + alternatives + r')' + revision + r'\s*(?:p(?:age)?\.?\s*(\d+)|第\s*(\d+)\s*頁)(?!\d)'

    def this_page(match):
        page = match[1] or match[2]
        if chinese:
            return f'本文件第 {page} 頁'
        start = re.search(r'(?:^|[.!?])\s*$', text[:match.start()]) is not None
        return f'{"This" if start else "this"} document (p. {page})'

    text = re.sub(page_pattern, this_page, text, flags=re.I | re.ASCII)
    alternatives = '|'.join(re.escape(name) for name in sorted(names, key=len, reverse=True) if len(name) > 1)
    pattern = COMMENT_SOURCE.pattern
    if alternatives:
        pattern += r'|(?<![\w-])(' + alternatives + r')(?![\w-])' + revision

    def source_token(match):
        if match[1] == destination:
            return '本文件' if chinese else 'this document'
        key = names.get(match[2].casefold()) if match[1] is None else None
        return f'[[{key}]]' if key and key != destination else match[0]

    return re.sub(pattern, source_token, text, flags=re.I | re.ASCII)


def supplier_comment(issue, field, items, general_for, sources, source_codes, references):
    chinese = field == 'comment_zh'
    language = 'zh-Hant' if chinese else 'en'
    hidden = ' hidden' if chinese else ''
    if chinese and field not in issue:
        return f'<p class="comment-text" lang="{language}" data-template=""{hidden}></p>'
    comment = required(issue, field)
    destination = issue['comment_placement']['source']
    names = comment_names(sources, source_codes, [destination, *references])
    comment = normalize_comment_sources(comment, names, destination, chinese)
    if any(re.search(r'(?<![\w-])' + re.escape(item) + r'(?![\w-])', comment, flags=re.ASCII) is None for item in items):
        prefix, punctuation = ('受影響項目：', '。') if chinese else ('Affected items: ', '.')
        comment += '\n' + prefix + ', '.join(items) + punctuation
    if general_for:
        heading = f'[general comment for {general_for}]'
        if not comment.startswith(heading + '\n'):
            comment = heading + '\n' + comment
    displayed = comment
    missing_files = []
    for key in references:
        token = f'[[{key}]]'
        name = sources[key][0].name
        if token in comment:
            displayed = displayed.replace(token, name)
        else:
            missing_files.append(name)
    if missing_files:
        heading = '參考文件：' if chinese else 'Reference files:'
        displayed += '\n\n' + heading + '\n' + '\n'.join(f'- {name}' for name in missing_files)
    return f'<p class="comment-text" lang="{language}" data-template="{escape(comment)}"{hidden}>{escape(displayed)}</p>'


def comment_destination(issue, sources, items, stack, pdfs):
    placement = issue.get('comment_placement')
    if not isinstance(placement, dict):
        raise ValueError('A formal finding requires comment_placement.')
    source = required(placement, 'source')
    path, label = sources[source]
    page = placement.get('page')
    if path.suffix.lower() == '.pdf' or page is not None:
        validate_source_page(path, page, source, stack, pdfs)
        position = f'p. {page}'
    else:
        position = required(placement, 'location')
    general_for = required(placement, 'general_for') if 'general_for' in placement else ''
    if general_for and len(items) < 2:
        raise ValueError('A general comment requires at least two affected identifiers.')
    return file_link(path, f'{label} · {position}', page), general_for


def annotation_destination(issue, sources, pdfs, fingerprints):
    placement = issue['comment_placement']
    path, label = sources[placement['source']]
    if path.suffix.lower() != '.pdf':
        return ''
    if path not in fingerprints:
        digest = sha256()
        with path.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(chunk)
        fingerprints[path] = digest.hexdigest()
    page = placement['page']
    marks = []
    for shot in issue.get('evidence', []):
        if shot.get('source') == placement['source'] and shot.get('page') == page and 'regions' in shot:
            for mark in map(rectangle, shot.get('highlights', [])):
                if mark not in marks:
                    marks.append(mark)
    info = {'source': placement['source'], 'file': path.name, 'label': label, 'page_count': len(pdfs[path]),
            'sha256': fingerprints[path], 'page': page, 'marks': marks}
    return f' data-pdf-annotation="{escape(json.dumps(info, ensure_ascii=False), quote=True)}"'


def issue_classification(issue):
    if 'classification' not in issue:
        return 'unclassified'
    classification = required(issue, 'classification')
    if classification not in CLASSIFICATIONS:
        raise ValueError(f'Unknown finding classification: {classification!r}.')
    return classification


def validate_delivery_issue(issue, classification):
    key = issue['id']
    if classification == 'unclassified':
        raise ValueError(f'{key}: a delivery finding requires classification.')
    if not isinstance(issue.get('finding'), dict):
        raise ValueError(f'{key}: a delivery finding requires the structured finding object.')
    required(issue['finding'], 'issue')
    if classification in VENDOR_ACTION:
        try:
            required(issue, 'comment_zh')
            evidence = issue.get('evidence', [])
            limit = required(issue, 'evidence_limit') if 'evidence_limit' in issue else ''
            if not evidence and not limit:
                raise ValueError('Record the evidence or explain the evidence limit.')
            for shot in evidence:
                highlights = shot.get('highlights', [])
                if not highlights and not limit:
                    raise ValueError('Mark the key fields in each evidence crop with highlights.')
                if 'regions' in shot:
                    regions = [rectangle(region) for region in shot['regions']]
                    for left, top, right, bottom in map(rectangle, highlights):
                        if not any(l <= left and t <= top and r >= right and b >= bottom for l, t, r, b in regions):
                            raise ValueError('Each highlight must be fully visible in at least one evidence region.')
        except ValueError as error:
            raise ValueError(f'{key}: {error}') from error


def issue_track(issue):
    track = required(issue, 'track') if 'track' in issue else 'main'
    if track not in TRACKS:
        raise ValueError(f'Unknown finding track: {track!r}.')
    return track


def finding_connections(issues, tracks):
    connections = {key: [] for key in issues}
    for key, issue in issues.items():
        for related in identifier_list(issue.get('related_findings', []), 'related_findings'):
            if tracks[key] != 'main' or tracks.get(related) not in {'target', 'reference'}:
                raise ValueError(f'{key}: related_findings must link a comparison finding to a document finding.')
            connections[key].append((related, required(issues[related], 'title')))
            connections[related].append((key, required(issue, 'title')))
    return connections


def render_tracks(cards):
    return '\n'.join(
        f'<details class="issue-track" data-track="{track}" open>'
        f'<summary class="track-heading" title="{escape(TRACK_DEFINITIONS[track])}">{title}（{len(cards[track])}）</summary>'
        f'<div class="issues">{"".join(cards[track])}</div></details>'
        for track, title in TRACKS.items() if cards[track]
    )


def render_cleared(cards):
    if not cards:
        return ''
    return (
        f'<details class="cleared-section" id="cleared-review"><summary>AI 已檢查／無需處理（{len(cards)}）</summary>'
        f'<div class="issues">{"".join(cards)}</div></details>'
    )


def navigation_item(index, key, title):
    return f'<li><a class="issue-link" href="#{key}"><span class="num">{index:02d}</span>{escape(title)}</a></li>'


def render_navigation(groups):
    cleared = groups['cleared']
    cleared_group = ''
    if cleared:
        cleared_group = ('<details class="nav-track" data-track="cleared">'
                         f'<summary class="nav-track-label">AI 已檢查／無需處理（{len(cleared)}）</summary>'
                         f'<ol>{"".join(cleared)}</ol></details>')
    return cleared_group + '\n'.join(
        f'<div class="nav-track" data-track="{track}"><p class="nav-track-label" title="{escape(TRACK_DEFINITIONS[track])}">{TRACKS[track]}</p>'
        f'<ol>{"".join(groups[track])}</ol></div>'
        for track in TRACKS if groups[track]
    )


def render_finding(issue, classification, aliases):
    finding = issue.get('finding')
    if not isinstance(finding, dict):
        return f'<p class="finding">{source_text(required(issue, "finding"), aliases)}</p>'

    if classification in VENDOR_ACTION:
        kind, label = 'finding-issue', '問題'
    elif classification == 'no-issue':
        kind, label = 'finding-confirmed', '結果'
    else:
        kind = 'finding-neutral'
        label = '內部紀錄' if classification == 'internal-note' else '待分類'
    lines = [('issue', kind, label), ('impact', 'finding-neutral', '影響'),
             ('next_step', 'finding-neutral', '下一步'), ('confirmed', 'finding-confirmed', '已核對')]
    body = ''.join(
        f'<p class="finding-line {style}"><strong>{heading}</strong><span>{source_text(required(finding, field), aliases)}</span></p>'
        for field, style, heading in lines if field == 'issue' or field in finding
    )
    return f'<div class="finding finding-lines">{body}</div>'


def issue_card(index, issue, shots, label, items, issue_types, classification, *, track, related, aliases, destination=None, annotation='', comments='', references=()):
    result = {key: escape(required(issue, key)) for key in ('id', 'title')}
    target = source_text(required(issue, 'target_location'), aliases)
    locations = ''
    if track == 'main' or 'reference_location' in issue:
        location_label = '比對依據' if track == 'main' else '其他位置或依據'
        reference = source_text(required(issue, 'reference_location'), aliases)
        locations = f'<dt>{location_label}</dt><dd>{reference}</dd>'
    finding = render_finding(issue, classification, aliases)
    related_block = ''
    if related:
        links = ''.join(f'<li><a href="#{key}">{escape(title)}</a></li>' for key, title in related)
        related_block = f'<div class="related-findings"><strong>相關問題</strong><ul>{links}</ul></div>'
    actionable = classification in VENDOR_ACTION
    comment_block = ''
    if actionable:
        position, general_for = destination
        reference_data = escape(json.dumps(references))
        general_note = '<span>共通 comment，貼一次</span>' if general_for else ''
        comment_block = f'''<div class="comment" id="comment:{result['id']}" data-references="{reference_data}"{annotation}>
        <div class="comment-head">
          <strong>給廠商的審查意見</strong>
          <div class="comment-actions">
            <select class="comment-language" aria-label="審查意見語言：{result['title']}">
              <option value="en">English</option><option value="zh-Hant">繁體中文</option>
            </select>
            <button class="close save-note" type="button" data-edit-comment>編輯</button>
            <button class="copy" type="button" data-copy="one">複製</button>
          </div>
        </div>
        <p class="comment-placement"><strong>建議貼在</strong> {position} {general_note}</p>
        {comments}
        <p class="missing-comment" hidden>尚未提供此語言的審查意見。</p>
        <label class="comment-approval" hidden>註解決定 <select class="annotation-choice" aria-label="註解決定：{result['title']}"><option value="">待確認</option><option value="approve">同意</option><option value="skip">不需要</option></select></label>
      </div>'''
    elif classification == 'unclassified' and issue.get('comment'):
        draft = escape(required(issue, 'comment'))
        chinese = f'''<p lang="zh-Hant">{escape(required(issue, 'comment_zh'))}</p>''' if issue.get('comment_zh') else ''
        comment_block = f'<details class="draft-comment"><summary>待分類 comment 草稿</summary><p lang="en">{draft}</p>{chinese}</details>'
    scope = escape(issue.get('scope') or ' / '.join(value for value in issue_types if value))
    types = escape(json.dumps(issue_types, ensure_ascii=False))
    lesson = escape(issue.get('lesson', ''))
    notes = f'<details class="lesson"><summary>核對要點</summary><p>{lesson}</p></details>' if lesson else ''
    evidence = f'<div class="evidence" aria-label="文件證據截圖">{shots}</div>' if shots else ''
    if issue.get('evidence_limit'):
        evidence += f'<p class="evidence-limit">證據限制 · {escape(required(issue, "evidence_limit"))}</p>'
    reviewed_label = '參考文件' if track == 'reference' else '受審文件'
    return f'''<article class="issue" id="{result['id']}" data-number="{index:02d}" data-types="{types}" data-classification="{classification}" data-track="{track}">
      <header class="issue-heading">
        <span class="num">{index:02d}</span>
        <span class="route-pill" title="{escape(TRACK_DEFINITIONS[track])}">{TRACKS[track]}</span>
        <h2>{result['title']}</h2>
        <label class="check"><input type="checkbox" class="review-check" aria-label="已確認：{result['title']}">已確認</label>
      </header>
      <p class="check-status" role="status"></p>
      {f'<p class="group">{scope}</p>' if scope else ''}
      {affected_list(label, items, actionable)}
      {finding}
      {comment_block}
      {related_block}
      <details class="review-note">
        <summary>我的 comment <span class="note-mark" hidden>已儲存</span></summary>
        <textarea rows="3" aria-label="我的 comment：{result['title']}"></textarea>
        <div class="note-actions">
          <button class="close save-note" type="button">儲存</button>
          <span class="note-status" role="status"></span>
        </div>
      </details>
      <details class="sources">
        <summary>文件位置與證據</summary>
        <dl class="locations">
          <dt>{reviewed_label}</dt><dd>{target}</dd>
          {locations}
        </dl>
        {evidence}
      </details>
      {notes}
    </article>'''


def render(args):
    if args.output.suffix.lower() != '.html':
        raise ValueError('Report output must use the .html extension.')
    payload = json.loads(args.input.read_text(encoding='utf-8-sig'))
    folder = args.input.resolve().parent
    sources, inventories, aliases, roles, source_codes = {}, {}, {}, {}, {}
    for source in payload['sources']:
        key = required(source, 'id')
        if key in sources or not re.fullmatch(r'[\w-]+', key, flags=re.ASCII):
            raise ValueError(f'Duplicate or invalid source ID: {key}')
        path = local_path(folder, required(source, 'path'))
        if path == args.output.resolve():
            raise ValueError('Report output must differ from source documents.')
        label = required(source, 'label')
        sources[key] = path, label
        if 'role' in source:
            role = required(source, 'role')
            if role not in SOURCE_ROLES:
                raise ValueError(f'Unknown source role: {role!r}.')
            roles[key] = SOURCE_ROLES[role]
        source_codes[key] = list(dict.fromkeys([key, *identifier_list(source.get('aliases', []), 'sources[].aliases')]))
        for alias in source_codes[key]:
            if alias in aliases and aliases[alias] != path:
                raise ValueError(f'Duplicate source alias: {alias!r}.')
            aliases[alias] = path
        items = set(identifier_list(source['items'], 'sources[].items')) if 'items' in source else None
        complete = source.get('inventory_complete', True)
        if type(complete) is not bool:
            raise ValueError('inventory_complete must be true or false.')
        inventories[key] = file_link(path, label), items, complete
    if not sources:
        raise ValueError('At least one source document is required.')

    issue_records, tracks = {}, {}
    for issue in payload['issues']:
        key = required(issue, 'id')
        if key in issue_records or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', key):
            raise ValueError(f'Duplicate or invalid issue ID: {key}')
        issue_records[key] = issue
        tracks[key] = issue_track(issue)
    connections = finding_connections(issue_records, tracks)
    cards = {track: [] for track in TRACKS}
    nav = {track: [] for track in TRACKS}
    nav['cleared'] = []
    cleared = []
    identifiers = {}
    cited = set()
    default_label = required(payload, 'identifier_label') if 'identifier_label' in payload else '識別碼'
    item_types = payload.get('item_types', {})
    if not isinstance(item_types, dict):
        raise ValueError('item_types must map exact identifiers to type names.')
    item_types = {item: required(item_types, item) for item in item_types}
    with ExitStack() as stack:
        pdfs = {}
        fingerprints = {}
        for index, (key, issue) in enumerate(issue_records.items(), 1):
            track = tracks[key]
            label = required(issue, 'identifier_label') if 'identifier_label' in issue else default_label
            items = affected_items(issue)
            issue_types = sorted({item_types.get(item, '') for item in items}) if label == default_label else ['']
            classification = issue_classification(issue)
            if args.strict:
                validate_delivery_issue(issue, classification)
            destination = None
            annotation = ''
            references = []
            comments = ''
            if classification in VENDOR_ACTION:
                destination = comment_destination(issue, sources, items, stack, pdfs)
                annotation = annotation_destination(issue, sources, pdfs, fingerprints)
                references = comment_reference_ids(issue, sources, aliases)
                cited.update(references)
                comments = ''.join(supplier_comment(issue, field, items, destination[1], sources, source_codes, references)
                                   for field in ('comment', 'comment_zh'))
                for item in items:
                    identifiers.setdefault((label, item), []).append((index, key))
            shots = '\n'.join(evidence_card(item, sources, folder, stack, pdfs) for item in issue.get('evidence', []))
            card = issue_card(index, issue, shots, label, items, issue_types, classification,
                              track=track, related=connections[key], aliases=aliases, destination=destination,
                              annotation=annotation, comments=comments, references=references)
            entry = navigation_item(index, key, required(issue, 'title'))
            if classification == 'no-issue':
                cleared.append(card)
                nav['cleared'].append(entry)
            else:
                cards[track].append(card)
                nav[track].append(entry)

    coverage = report_coverage(payload.get('review_coverage'), inventories, roles, default_label, args.strict)
    template = Template(ASSET.read_text(encoding='utf-8'))
    annotations = ''
    if fingerprints:
        license_notice = (ASSET.parent / 'pdf-lib' / 'LICENSE.md').read_text(encoding='utf-8')
        pdf_library = (ASSET.parent / 'pdf-lib' / 'pdf-lib.min.js').read_text(encoding='utf-8').split('//# sourceMappingURL=', 1)[0]
        annotations = (f'<!--\n{license_notice}\n-->\n<script>{pdf_library}</script>\n'
                       f'<script>{ASSET.with_name("report-annotations.js").read_text(encoding="utf-8")}</script>')
    report = template.substitute(
        title=escape(required(payload, 'title')),
        document=escape(required(payload, 'document')),
        summary=escape(required(payload, 'summary')),
        toc=render_navigation(nav),
        comment_source_names=comment_source_names(sources, roles, cited),
        comment_names_script=ASSET.with_name('report-comment-names.js').read_text(encoding='utf-8'),
        overview=report_overview(identifiers, inventories, default_label, source_catalog(sources, roles, source_codes), coverage, sources),
        issues=render_tracks(cards),
        cleared=render_cleared(cleared),
        types=escape(json.dumps(sorted(set(item_types.values())), ensure_ascii=False)),
        main_definition=escape(TRACK_DEFINITIONS['main']),
        target_definition=escape(TRACK_DEFINITIONS['target']),
        reference_definition=escape(TRACK_DEFINITIONS['reference']),
        crest=report_crest(),
        hide_sidebar='' if any(nav.values()) else 'hidden',
        layout='' if any(nav.values()) else 'no-issues',
        annotations=annotations,
    )
    temporary = None
    try:
        with NamedTemporaryFile(mode='w', encoding='utf-8', suffix='.tmp', dir=args.output.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(report)
        temporary.replace(args.output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    print(f'{args.output.name}: {len(issue_records)} finding(s), {len(sources)} local source(s).')


def parser():
    app = argparse.ArgumentParser(description=__doc__)
    commands = app.add_subparsers(required=True)
    inspect = commands.add_parser('inspect', help='List PDF page counts and locate search terms.')
    inspect.add_argument('pdfs', nargs='+', type=Path)
    inspect.add_argument('--pages', help='1-based range such as 2,5-10.')
    inspect.add_argument('--find', action='append', default=[], help='Find a phrase. Repeat for additional phrases.')
    inspect.add_argument('--limit', type=positive_limit, default=25, help='Maximum search hits per PDF.')
    inspect.set_defaults(run=inspect_pdf)

    extract = commands.add_parser('extract', help='Read a bounded local text excerpt from a PDF page.')
    extract.add_argument('pdf', type=Path)
    extract.add_argument('page', type=int)
    extract.add_argument('--region', required=True, type=cli_rectangle)
    extract.add_argument('--limit', type=positive_limit, default=1500, help='Maximum characters to emit.')
    extract.set_defaults(run=extract_region)

    crop = commands.add_parser('crop', help='Save one or more bands from a PDF page to a cropped PNG.')
    crop.add_argument('pdf', type=Path)
    crop.add_argument('page', type=int)
    crop.add_argument('output', type=Path)
    crop.add_argument('--region', action='append', required=True, type=cli_rectangle)
    crop.add_argument('--highlight', action='append', default=[], type=cli_rectangle)
    crop.set_defaults(run=crop_to_file)

    html = commands.add_parser('render', help='Generate the offline HTML report from a JSON specification.')
    html.add_argument('input', type=Path)
    html.add_argument('output', type=Path)
    html.add_argument('--strict', action='store_true', help='Require a classification, structured findings, and bilingual formal comments for new deliveries.')
    html.set_defaults(run=render)
    return app


if __name__ == '__main__':
    app = parser()
    args = app.parse_args()
    try:
        args.run(args)
    except (OSError, TypeError, ValueError, KeyError, pdfium.PdfiumError) as error:
        app.exit(1, f'Error: {error}\n')
