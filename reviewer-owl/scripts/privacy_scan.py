"""Check a PDF locally and return only warning labels, pages and small graphic previews."""

import base64
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
import sys
import unicodedata

import pypdfium2 as pdfium
from pypdfium2 import raw


WARNING_LABELS = {
    '機密／保密': r'機密|保密|密件|敏感資料',
    '限內部使用': r'(僅限|只限|限供|限|僅供|只供)內部|內部(使用|資料|文件|專用)',
    '限制外傳': r'(不得|禁止|嚴禁|勿|切勿|請勿)(外傳|外流|散布|轉傳|轉載|對外)',
    'Confidential': r'\bconfidential(?:ity)?\b',
    'Internal use only': r'\b(?:for\s+)?internal\s+use\s+only\b|\bcompany\s+internal\b',
    'Restricted distribution': r'\b(?:do\s+not\s+distribut[e]|not\s+for\s+(?:external\s+)?distribution|restricted\s+distribution|proprietary\s+(?:information|and\s+confidential)|unauthori[sz]ed\s+disclosure)\b',
}


def warning_labels(text):
    normalized = unicodedata.normalize('NFKC', text)
    normalized = re.sub(r'(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])', '', normalized)
    return {name for name, pattern in WARNING_LABELS.items() if re.search(pattern, normalized, re.I)}


class WindowsOcr:
    def __init__(self):
        self.process = None
        self.languages = []

    def recognize(self, image):
        if self.process is None:
            self.process = subprocess.Popen(
                ['powershell.exe', '-NoProfile', '-NonInteractive', '-File',
                 str(Path(__file__).with_name('privacy_ocr.ps1'))],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding='utf-8', creationflags=subprocess.CREATE_NO_WINDOW,
            )
            self.languages = json.loads(self.process.stdout.readline())
        if not self.languages:
            return []
        buffer = BytesIO()
        image.save(buffer, format='PNG')
        self.process.stdin.write(base64.b64encode(buffer.getvalue()).decode('ascii') + '\n')
        self.process.stdin.flush()
        return json.loads(self.process.stdout.readline()) or []

    def close(self):
        if self.process is not None:
            self.process.communicate()


def graphics_on(page):
    left, bottom, right, top = page.get_bbox()
    width, height = right - left, top - bottom
    graphics = []
    embedded_graphics = False
    kinds = [raw.FPDF_PAGEOBJ_IMAGE, raw.FPDF_PAGEOBJ_FORM, raw.FPDF_PAGEOBJ_PATH]
    for obj in page.get_objects(filter=kinds, max_depth=1):
        x0, y0, x1, y1 = obj.get_bounds()
        w, h = (x1 - x0) / width, (y1 - y0) / height
        if obj.type in kinds[:2] and w * h >= .06:
            embedded_graphics = True
        near_edge = y1 >= top - height * .24 or y0 <= bottom + height * .18
        logo_size = .035 <= w <= .48 and .028 <= h <= .20
        if near_edge and logo_size and (obj.type != raw.FPDF_PAGEOBJ_PATH or w * h >= .004):
            graphics.append((max(left, x0), max(bottom, y0), min(right, x1), min(top, y1)))
    return graphics, embedded_graphics


def preview(image, position, region):
    x0, y0, x1, y1 = region
    if x0 >= x1 or y0 >= y1:
        return None
    first, second = position.to_bitmap(x0, y0), position.to_bitmap(x1, y1)
    left, right = sorted((first[0], second[0]))
    top, bottom = sorted((first[1], second[1]))
    if left >= right or top >= bottom:
        return None
    tile = image.crop((max(0, left - 4), max(0, top - 4),
                       min(right + 4, image.width), min(bottom + 4, image.height)))
    tile.thumbnail((200, 90))
    output = BytesIO()
    tile.save(output, format='PNG')
    return base64.b64encode(output.getvalue()).decode('ascii')


def scan(file):
    warnings = {}
    possible_logos = []
    thumbnails = []
    manual = []
    visual_review = []
    ocr = WindowsOcr()
    ocr_available = True
    try:
        with pdfium.PdfDocument(file) as doc:
            count = len(doc)
            for index in range(count):
                number = index + 1
                page = doc[index]
                try:
                    textpage = page.get_textpage()
                    try:
                        text = textpage.get_text_range()
                    finally:
                        textpage.close()
                    labels = warning_labels(text)
                    regions, embedded_graphics = graphics_on(page)
                    if regions:
                        possible_logos.append(number)
                    if embedded_graphics:
                        visual_review.append(number)
                    needs_ocr = embedded_graphics or bool(regions) or len(text.strip()) < 24
                    take_preview = bool(regions) and len(thumbnails) < 6
                    recognized = []
                    if take_preview or (needs_ocr and ocr_available):
                        scale = min(2.25, 2000 / max(page.get_size()))
                        bitmap = page.render(scale=scale)
                        try:
                            image = bitmap.to_pil().convert('RGB')
                            if take_preview:
                                tile = preview(image, bitmap.get_posconv(page), regions[0])
                                if tile:
                                    thumbnails.append({'page': number, 'png': tile})
                            if needs_ocr and ocr_available:
                                try:
                                    recognized = ocr.recognize(image)
                                except (OSError, ValueError):
                                    ocr_available = False
                        finally:
                            bitmap.close()
                    for recognized_text in recognized:
                        labels.update(warning_labels(recognized_text))
                    languages = {lang.split('-')[0] for lang in ocr.languages}
                    if needs_ocr and (not {'en', 'zh'} <= languages or not any(text.strip() for text in recognized)):
                        manual.append(number)
                    for label in sorted(labels):
                        warnings.setdefault(label, []).append(number)
                except (pdfium.PdfiumError, ValueError, OSError):
                    manual.append(number)
                finally:
                    page.close()
    finally:
        ocr.close()
    return {'pages': count, 'warnings': warnings, 'possibleLogos': possible_logos,
            'manualPages': manual, 'visualReviewPages': visual_review, 'thumbnails': thumbnails}


if __name__ == '__main__':
    try:
        print(json.dumps(scan(sys.argv[1]), ensure_ascii=False))
    except (OSError, ValueError, pdfium.PdfiumError):
        sys.exit(1)
