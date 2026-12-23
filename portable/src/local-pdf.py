"""Index and locate evidence entirely on this computer. Never print document text."""

import argparse
import base64
from contextlib import closing
from hashlib import file_digest
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys

import pypdfium2 as pdfium


def ocr(page, powershell, script):
    if not powershell:
        return ''
    try:
        scale = min(2, 3200 / max(page.get_size()))
        with closing(page.render(scale=scale)) as bitmap, BytesIO() as image:
            bitmap.to_pil().save(image, format='PNG')
            encoded = base64.b64encode(image.getvalue()).decode('ascii') + '\n'
        finished = subprocess.run(
            [powershell, '-NoProfile', '-File', script], input=encoded, capture_output=True,
            text=True, encoding='utf-8', timeout=35, check=True,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
        )
        rows = finished.stdout.splitlines()
        values = json.loads(rows[1]) if len(rows) > 1 else None
        return max((item for item in (values or []) if isinstance(item, str)), key=len, default='')
    except (OSError, ValueError, subprocess.SubprocessError):
        return ''


def index(args):
    with args.pdf.open('rb') as stream:
        fingerprint = file_digest(stream, 'sha256').hexdigest()
    pages = []
    with pdfium.PdfDocument(args.pdf) as document:
        for number in range(len(document)):
            with closing(document[number]) as page, closing(page.get_textpage()) as text_page:
                text = text_page.get_text_range(0, text_page.count_chars())
                kind = 'text'
                if not text.strip():
                    text = ocr(page, args.powershell, args.ocr_script)
                    kind = 'ocr' if text.strip() else 'unreadable'
                pages.append({'text': text, 'kind': kind})
    args.output.write_text(json.dumps({'fingerprint': fingerprint, 'pages': pages}, ensure_ascii=False), encoding='utf-8')


def bounds(args):
    with pdfium.PdfDocument(args.pdf) as document, closing(document[args.page - 1]) as page, closing(page.get_textpage()) as text:
        width, height = page.get_size()
        boxes = []
        for index in range(args.start, min(args.end, text.count_chars())):
            try:
                left, bottom, right, top = text.get_charbox(index)
                if right > left and top > bottom:
                    boxes.append((left, bottom, right, top))
            except pdfium.PdfiumError:
                continue
        if not boxes:
            print('null')
            return
        left = max(0, min(box[0] for box in boxes) / width)
        right = min(1, max(box[2] for box in boxes) / width)
        top = max(0, 1 - max(box[3] for box in boxes) / height)
        bottom = min(1, 1 - min(box[1] for box in boxes) / height)
        if right <= left or bottom <= top or (right - left) * (bottom - top) > .25:
            print('null')
            return
        highlight = [left, top, right, bottom]
        region = [max(0, left - .025), max(0, top - .02), min(1, right + .025), min(1, bottom + .02)]
        print(json.dumps({'region': region, 'highlight': highlight}))


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(required=True)
    indexing = commands.add_parser('index')
    indexing.add_argument('pdf', type=Path)
    indexing.add_argument('output', type=Path)
    indexing.add_argument('--powershell')
    indexing.add_argument('--ocr-script')
    indexing.set_defaults(function=index)
    locating = commands.add_parser('bounds')
    locating.add_argument('pdf', type=Path)
    locating.add_argument('page', type=int)
    locating.add_argument('start', type=int)
    locating.add_argument('end', type=int)
    locating.set_defaults(function=bounds)
    args = parser.parse_args()
    args.function(args)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, pdfium.PdfiumError):
        sys.stderr.write('Cannot read local PDF or generate local evidence.\n')
        sys.exit(1)
