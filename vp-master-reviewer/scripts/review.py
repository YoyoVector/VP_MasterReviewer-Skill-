"""Inspect and crop local PDFs, or render an offline review from supplied findings."""

import argparse
import base64
from contextlib import ExitStack, closing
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
CLASSIFICATIONS = {
    'non-compliance': 'Non-compliance',
    'clarification-required': 'Clarification Required',
    'internal-note': 'Internal Note',
    'no-issue': 'No Issue',
    'unclassified': '待分類',
}
VENDOR_ACTION = {'non-compliance', 'clarification-required'}
TRACKS = {'main': '主線 · 受審文件', 'reference': '支線 · 參考文件'}
TRACK_LABELS = {'main': '主線', 'reference': '支線'}
SOURCE_ROLES = {'target': '受審文件', 'reference': '參考文件'}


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


def crop_page(pdf, number, regions, highlights):
    if not regions:
        raise ValueError('Provide at least one evidence region for a PDF page.')
    with closing(pdf_page(pdf, number)) as page, closing(raster(page)) as bitmap:
        image = bitmap.to_pil().convert('RGB')
    draw = ImageDraw.Draw(image)
    for highlight in highlights:
        draw.rounded_rectangle(pixel_box(rectangle(highlight), image.size), radius=4, outline='#b9491b', width=3)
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


def source_text(text, aliases):
    if not aliases:
        return escape(text)
    names = '|'.join(re.escape(name) for name in sorted(aliases, key=len, reverse=True))
    tokens = re.split(r'(?<![A-Za-z0-9_-])(' + names + r')(?![A-Za-z0-9_-])', text)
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


def source_catalog(sources, roles):
    files = []
    for key, (path, label) in sources.items():
        heading = f'{label} · {roles[key]}' if key in roles else label
        files.append(f'<li><strong>{escape(heading)}</strong>{file_link(path, path.name)}</li>')
    return f'<details class="source-catalog"><summary>文件代號與完整檔名</summary><ul>{"".join(files)}</ul></details>'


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


def report_overview(identifiers, inventories, label, catalog):
    affected = {item for field, item in identifiers if field == label}
    rows = []
    for link, items, complete in inventories:
        if items is None:
            total = count = '待確認'
        else:
            prefix = '' if complete else '至少 '
            total = f'{prefix}{len(items)}'
            count = f'{prefix}{len(items & affected)}'
        rows.append(f'<tr><th scope="row">{link}</th><td>{total}</td><td class="affected-count">{count}</td></tr>')
    return f'''<section class="overview" aria-labelledby="overview-title">
      <h2 id="overview-title">受影響項目總覽</h2>
      <p class="overview-caption">各文件的{escape(label)}去重計算，受影響數依正式 Vendor Comment 統計。</p>
      <div class="overview-table"><table>
        <thead><tr><th scope="col">文件</th><th scope="col">總數</th><th scope="col">受影響</th></tr></thead>
        <tbody>{''.join(rows)}</tbody>
      </table></div>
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


def supplier_comment(issue, field, items, prefix, punctuation, general_for):
    comment = required(issue, field)
    if any(re.search(r'(?<![\w-])' + re.escape(item) + r'(?![\w-])', comment, flags=re.ASCII) is None for item in items):
        comment += '\n' + prefix + ', '.join(items) + punctuation
    if general_for:
        heading = f'[general comment for {general_for}]'
        if not comment.startswith(heading + '\n'):
            comment = heading + '\n' + comment
    return escape(comment)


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


def issue_classification(issue):
    if 'classification' not in issue:
        return 'unclassified'
    classification = required(issue, 'classification')
    if classification not in CLASSIFICATIONS or classification == 'unclassified':
        raise ValueError(f'Unknown finding classification: {classification!r}.')
    return classification


def classification_options(classifications):
    return '\n'.join(
        f'<option value="{key}">{label}</option>'
        for key, label in CLASSIFICATIONS.items() if key in classifications
    )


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
            if tracks[key] != 'main' or tracks.get(related) != 'reference':
                raise ValueError(f'{key}: related_findings must link a main finding to a reference finding.')
            connections[key].append((related, required(issues[related], 'title')))
            connections[related].append((key, required(issue, 'title')))
    return connections


def render_tracks(cards):
    return '\n'.join(
        f'<section class="issue-track" data-track="{track}" aria-labelledby="track-{track}">'
        f'<h2 class="track-heading" id="track-{track}">{title}</h2>'
        f'<div class="issues">{"".join(cards[track])}</div></section>'
        for track, title in TRACKS.items() if cards[track]
    )


def render_cleared(cards):
    if not cards:
        return ''
    return (
        f'<details class="cleared-section" id="cleared-review"><summary>AI 已檢查／無需處理（{len(cards)}）</summary>'
        f'<div class="issues">{"".join(cards)}</div></details>'
    )


def navigation_item(index, key, title, actionable):
    comment_jump = f'<a class="comment-jump" href="#comment:{key}">廠商 comment</a>' if actionable else ''
    return (
        f'<li><a class="issue-link" href="#{key}"><span class="num">{index:02d}</span>{escape(title)}</a>'
        f'{comment_jump}</li>'
    )


def render_navigation(groups):
    return '\n'.join(
        f'<div class="nav-track" data-track="{track}"><p class="nav-track-label">{TRACK_LABELS[track]}</p>'
        f'<ol>{"".join(groups[track])}</ol></div>'
        for track in TRACKS if groups[track]
    )


def render_finding(issue, classification, aliases):
    finding = issue.get('finding')
    if not isinstance(finding, dict):
        return f'<p class="finding">{source_text(required(issue, "finding"), aliases)}</p>'

    confirmed = ''
    if 'confirmed' in finding:
        text = source_text(required(finding, 'confirmed'), aliases)
        confirmed = f'<p class="finding-line finding-confirmed"><strong>已核對</strong><span>{text}</span></p>'
    if classification in VENDOR_ACTION:
        kind, label = 'finding-issue', '待處理'
    elif classification == 'no-issue':
        kind, label = 'finding-confirmed', '已釐清'
    else:
        kind = 'finding-neutral'
        label = '內部紀錄' if classification == 'internal-note' else '待分類'
    conclusion = source_text(required(finding, 'issue'), aliases)
    return f'''<div class="finding finding-lines">
        {confirmed}
        <p class="finding-line {kind}"><strong>{label}</strong><span>{conclusion}</span></p>
      </div>'''


def issue_card(index, issue, shots, label, items, issue_types, classification, *, track, related, aliases, destination=None):
    result = {key: escape(required(issue, key)) for key in ('id', 'title')}
    target = source_text(required(issue, 'target_location'), aliases)
    reference = source_text(required(issue, 'reference_location'), aliases)
    finding = render_finding(issue, classification, aliases)
    related_block = ''
    if related:
        heading = '相關支線' if track == 'main' else '對應主線'
        links = ''.join(f'<li><a href="#{key}">{escape(title)}</a></li>' for key, title in related)
        related_block = f'<div class="related-findings"><strong>{heading}</strong><ul>{links}</ul></div>'
    actionable = classification in VENDOR_ACTION
    comment_block = ''
    if actionable:
        position, general_for = destination
        comment = supplier_comment(issue, 'comment', items, 'Affected items: ', '.', general_for)
        comment_zh = supplier_comment(issue, 'comment_zh', items, '受影響項目：', '。', general_for) if 'comment_zh' in issue else ''
        general_note = '<span>共通 comment，貼一次</span>' if general_for else ''
        comment_block = f'''<div class="comment" id="comment:{result['id']}">
        <div class="comment-head">
          <strong>廠商 comment</strong>
          <div class="comment-actions">
            <select class="comment-language" aria-label="廠商 comment 語言：{result['title']}">
              <option value="en">English</option><option value="zh-Hant">繁體中文</option>
            </select>
            <button class="copy" type="button" data-copy="one">複製</button>
          </div>
        </div>
        <p class="comment-placement"><strong>建議貼在</strong> {position} {general_note}</p>
        <p class="comment-text" lang="en">{comment}</p>
        <p class="comment-text" lang="zh-Hant" hidden>{comment_zh}</p>
        <p class="missing-comment" hidden>尚未提供中文 comment。</p>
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
    reviewed_label = '受審文件' if track == 'main' else '參考文件'
    return f'''<article class="issue" id="{result['id']}" data-number="{index:02d}" data-types="{types}" data-classification="{classification}" data-track="{track}">
      <header class="issue-heading">
        <span class="num">{index:02d}</span>
        <span class="route-pill">{TRACK_LABELS[track]}</span>
        <h2>{result['title']}</h2>
        <label class="check"><input type="checkbox" class="review-check" aria-label="已確認：{result['title']}">已確認</label>
      </header>
      <p class="check-status" role="status"></p>
      <p class="group"><span class="classification">{CLASSIFICATIONS[classification]}</span>{scope}</p>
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
          <dt>比對依據</dt><dd>{reference}</dd>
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
    sources, inventories, aliases, roles = {}, [], {}, {}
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
        for alias in [key, *identifier_list(source.get('aliases', []), 'sources[].aliases')]:
            if alias in aliases and aliases[alias] != path:
                raise ValueError(f'Duplicate source alias: {alias!r}.')
            aliases[alias] = path
        items = set(identifier_list(source['items'], 'sources[].items')) if 'items' in source else None
        complete = source.get('inventory_complete', True)
        if type(complete) is not bool:
            raise ValueError('inventory_complete must be true or false.')
        inventories.append((file_link(path, label), items, complete))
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
    cleared = []
    identifiers = {}
    classifications = set()
    default_label = required(payload, 'identifier_label') if 'identifier_label' in payload else '識別碼'
    item_types = payload.get('item_types', {})
    if not isinstance(item_types, dict):
        raise ValueError('item_types must map exact identifiers to type names.')
    item_types = {item: required(item_types, item) for item in item_types}
    with ExitStack() as stack:
        pdfs = {}
        for index, (key, issue) in enumerate(issue_records.items(), 1):
            track = tracks[key]
            label = required(issue, 'identifier_label') if 'identifier_label' in issue else default_label
            items = affected_items(issue)
            issue_types = sorted({item_types.get(item, '') for item in items}) if label == default_label else ['']
            classification = issue_classification(issue)
            if args.strict:
                validate_delivery_issue(issue, classification)
            destination = None
            if classification in VENDOR_ACTION:
                destination = comment_destination(issue, sources, items, stack, pdfs)
                for item in items:
                    identifiers.setdefault((label, item), []).append((index, key))
            shots = '\n'.join(evidence_card(item, sources, folder, stack, pdfs) for item in issue.get('evidence', []))
            card = issue_card(index, issue, shots, label, items, issue_types, classification,
                              track=track, related=connections[key], aliases=aliases, destination=destination)
            if classification == 'no-issue':
                cleared.append(card)
            else:
                cards[track].append(card)
                classifications.add(classification)
                nav[track].append(navigation_item(index, key, required(issue, 'title'), destination is not None))

    template = Template(ASSET.read_text(encoding='utf-8'))
    report = template.substitute(
        title=escape(required(payload, 'title')),
        document=escape(required(payload, 'document')),
        summary=escape(required(payload, 'summary')),
        toc=render_navigation(nav),
        overview=report_overview(identifiers, inventories, default_label, source_catalog(sources, roles)),
        issues=render_tracks(cards),
        cleared=render_cleared(cleared),
        types=escape(json.dumps(sorted(set(item_types.values())), ensure_ascii=False)),
        classifications=classification_options(classifications),
        hide_sidebar='' if any(cards.values()) else 'hidden',
        layout='' if any(cards.values()) else 'no-issues',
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
