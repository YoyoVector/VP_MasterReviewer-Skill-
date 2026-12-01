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
    return f'<a href="{escape(path.as_uri() + fragment)}" target="_blank" rel="noopener">{escape(label)}</a>'


def evidence_card(evidence, sources, folder, stack, pdfs):
    source = required(evidence, 'source')
    path, label = sources[source]
    caption = required(evidence, 'caption')
    page = evidence.get('page')
    if page is not None:
        if path.suffix.lower() != '.pdf':
            raise ValueError('Use location for a non-PDF source.')
        if path not in pdfs:
            pdfs[path] = stack.enter_context(pdfium.PdfDocument(path))
        if type(page) is not int or not 1 <= page <= len(pdfs[path]):
            raise ValueError(f'Invalid page {page!r} for evidence from {source}.')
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


def affected_list(label, items):
    values = ' '.join(f'<span class="reference-code">{escape(item)}</span>' for item in items)
    return f'<div class="affected"><strong>受影響 {escape(label)}</strong>{values}</div>'


def affected_index(identifiers):
    if not identifiers:
        return ''
    rows = []
    for (label, item), issues in identifiers.items():
        links = ' '.join(f'<a href="#{key}" aria-label="問題 {number:02d}">{number:02d}</a>' for number, key in issues)
        rows.append(f'<tr><td>{escape(label)}</td><td>{escape(item)}</td><td>{links}</td></tr>')
    return f'''<details class="affected-index"><summary>受影響項目總覽（{len(identifiers)}）</summary>
      <div class="affected-scroll"><table>
        <thead><tr><th scope="col">識別欄位</th><th scope="col">識別碼</th><th scope="col">相關問題</th></tr></thead>
        <tbody>{''.join(rows)}</tbody>
      </table></div>
    </details>'''


def affected_items(issue):
    values = issue.get('affected_items')
    if not isinstance(values, list) or not values or any(not isinstance(item, str) or not item.strip() for item in values):
        raise ValueError('Each issue needs a non-empty affected_items list of exact identifiers.')
    return list(dict.fromkeys(item.strip() for item in values))


def issue_card(index, issue, shots, label, items):
    result = {key: escape(required(issue, key)) for key in ('id', 'title', 'target_location', 'reference_location', 'finding')}
    comment = required(issue, 'comment')
    if any(re.search(r'(?<![\w-])' + re.escape(item) + r'(?![\w-])', comment) is None for item in items):
        comment += '\nAffected items: ' + ', '.join(items) + '.'
    scope = escape(issue.get('scope', ''))
    lesson = escape(issue.get('lesson', ''))
    notes = f'<details><summary>核對要點</summary><p>{lesson}</p></details>' if lesson else ''
    evidence = f'<div class="evidence" aria-label="文件證據截圖">{shots}</div>' if shots else ''
    return f'''<article class="issue" id="{result['id']}">
      <header class="issue-heading"><span class="num">{index:02d}</span><h2>{result['title']}</h2><span class="group">{scope}</span></header>
      {affected_list(label, items)}
      <dl class="locations">
        <dt>受審文件</dt><dd>{result['target_location']}</dd>
        <dt>對照文件</dt><dd>{result['reference_location']}</dd>
      </dl>
      <p class="finding">{result['finding']}</p>
      <div class="comment">
        <div class="comment-head"><strong>廠商 comment</strong><button class="copy" type="button" data-copy="one">複製 comment</button></div>
        <p class="comment-text" lang="en">{escape(comment)}</p>
      </div>
      {evidence}
      {notes}
    </article>'''


def render(args):
    if args.output.suffix.lower() != '.html':
        raise ValueError('Report output must use the .html extension.')
    payload = json.loads(args.input.read_text(encoding='utf-8-sig'))
    folder = args.input.resolve().parent
    sources = {}
    for source in payload['sources']:
        key = required(source, 'id')
        if key in sources or not re.fullmatch(r'[\w-]+', key, flags=re.ASCII):
            raise ValueError(f'Duplicate or invalid source ID: {key}')
        path = local_path(folder, required(source, 'path'))
        if path == args.output.resolve():
            raise ValueError('Report output must differ from source documents.')
        sources[key] = path, required(source, 'label')
    if not sources:
        raise ValueError('At least one source document is required.')

    cards, nav, issue_ids, identifiers = [], [], set(), {}
    default_label = required(payload, 'identifier_label') if 'identifier_label' in payload else '識別碼'
    with ExitStack() as stack:
        pdfs = {}
        for index, issue in enumerate(payload['issues'], 1):
            key = required(issue, 'id')
            if key in issue_ids or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', key):
                raise ValueError(f'Duplicate or invalid issue ID: {key}')
            issue_ids.add(key)
            label = required(issue, 'identifier_label') if 'identifier_label' in issue else default_label
            items = affected_items(issue)
            for item in items:
                identifiers.setdefault((label, item), []).append((index, key))
            shots = '\n'.join(evidence_card(item, sources, folder, stack, pdfs) for item in issue.get('evidence', []))
            cards.append(issue_card(index, issue, shots, label, items))
            nav.append(f'<li><a href="#{key}"><span class="num">{index:02d}</span>{escape(required(issue, "title"))}</a></li>')

    template = Template(ASSET.read_text(encoding='utf-8'))
    report = template.substitute(
        title=escape(required(payload, 'title')),
        document=escape(required(payload, 'document')),
        summary=escape(required(payload, 'summary')),
        sources='\n'.join(file_link(path, label) for path, label in sources.values()),
        toc='\n'.join(nav),
        affected_index=affected_index(identifiers),
        issues='\n'.join(cards),
        hide_sidebar='' if cards else 'hidden',
        layout='' if cards else 'no-issues',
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
    print(f'{args.output.name}: {len(cards)} issue(s), {len(sources)} local source(s).')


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
    html.set_defaults(run=render)
    return app


if __name__ == '__main__':
    app = parser()
    args = app.parse_args()
    try:
        args.run(args)
    except (OSError, TypeError, ValueError, KeyError, pdfium.PdfiumError) as error:
        app.exit(1, f'Error: {error}\n')
