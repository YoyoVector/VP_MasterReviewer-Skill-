"""Create fictional PDFs and run the local PDF comparison used by the developer option."""

from contextlib import closing
from ctypes import c_ushort
from io import BytesIO
import json
from pathlib import Path
import sys

from PIL import Image, ImageDraw
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c

from deepseek_scan import check_documents, compare, read_inputs


DOCUMENTS = (
    ('target', 'DEMO-01-test-certificate.pdf', 'Test Certificate', (
        ('DEMO-PSV-101', 'Set pressure', '9.00 bar-g'),
        ('DEMO-PSV-102', 'Set pressure', '12.00 bar-g'),
        ('DEMO-PCV-201', 'Operating pressure', '6.00 bar-g'),
        ('DEMO-PCV-202', 'Operating pressure', '7.00 bar-g'),
        ('DEMO-PSV-103', 'Set pressure', '8.00 bar-g'),
        ('DEMO-PSV-103', 'Set pressure', '9.00 bar-g'),
    )),
    ('reference', 'DEMO-02-project-datasheet.pdf', 'Project Datasheet', (
        ('DEMO-PSV-101', 'Set pressure', '10.00 bar-g'),
        ('DEMO-PSV-102', 'Set pressure', '10.00 bar-g'),
        ('DEMO-PCV-201', 'Operating pressure', '6.00 bar-g'),
    )),
    ('reference', 'DEMO-03-vendor-datasheet.pdf', 'Vendor Datasheet', (
        ('DEMO-PSV-101', 'Set pressure', '9.50 bar-g'),
        ('DEMO-PCV-201', 'Operating pressure', '6.00 bar-g'),
        ('DEMO-PCV-202', 'Operating pressure', '6.50 bar-g'),
        ('DEMO-PCV-203', 'Operating pressure', '5.00 bar-g'),
        ('DEMO-PCV-203', 'Operating pressure', '5.50 bar-g'),
    )),
)
PAGE_SIZE = (612, 792)


def put_text(page, text, x, y, size):
    value = (text + '\0').encode('utf-16-le')
    utf16 = (c_ushort * (len(value) // 2)).from_buffer_copy(value)
    raw = pdfium_c.FPDFPageObj_NewTextObj(page.pdf, b'Helvetica', size)
    if not raw:
        raise ValueError('Could not create text for the fictional PDF.')
    obj = pdfium.PdfObject(raw, pdf=page.pdf)
    if not pdfium_c.FPDFText_SetText(obj, utf16):
        obj.close()
        raise ValueError('Could not write text for the fictional PDF.')
    obj.set_matrix(pdfium.PdfMatrix(e=x, f=y))
    page.insert_obj(obj)


def write_document(path, label, records, scanned_appendix):
    with pdfium.PdfDocument.new() as pdf:
        for number, (tag, field, value) in enumerate(records, 1):
            with closing(pdf.new_page(*PAGE_SIZE)) as page:
                put_text(page, 'REVIEWER OWL  /  FICTIONAL TEST DATA', 54, 738, 11)
                put_text(page, label, 54, 700, 27)
                put_text(page, f'Page {number} of {len(records) + scanned_appendix}', 54, 670, 11)
                put_text(page, 'Equipment Tag', 54, 602, 12)
                put_text(page, tag, 54, 578, 17)
                put_text(page, f'{field}: {value}', 54, 548, 16)
                if label == 'Project Datasheet':
                    put_text(page, 'Acceptance: recorded set pressure must equal this specified value.', 54, 507, 12)
                page.gen_content()
        if scanned_appendix:
            # An image-only page exercises the report's incomplete inventory state.
            image = Image.new('RGB', (500, 156), '#f3f2ef')
            draw = ImageDraw.Draw(image)
            draw.text((22, 26), 'FICTIONAL SCANNED APPENDIX', fill='#172438')
            draw.text((22, 62), 'Equipment Tag: DEMO-PCV-204', fill='#172438')
            with BytesIO() as jpeg, closing(pdf.new_page(*PAGE_SIZE)) as page:
                image.save(jpeg, format='JPEG')
                image_object = pdfium.PdfImage.new(pdf)
                image_object.load_jpeg(jpeg, inline=True, autoclose=False)
                image_object.set_matrix(pdfium.PdfMatrix(a=500, d=156, e=54, f=525))
                page.insert_obj(image_object)
                page.gen_content()
        pdf.save(path)


def run_demo(directory):
    inputs = directory / 'demo-inputs'
    inputs.mkdir()
    request = {'engine': 'demo', 'targets': [], 'references': []}
    for role, name, label, records in DOCUMENTS:
        path = inputs / name
        write_document(path, label, records, label == 'Vendor Datasheet')
        request[role + 's'].append(str(path))
    (directory / 'request.json').write_text(json.dumps(request, indent=2), encoding='utf-8')

    sources, fields, readable, pages = read_inputs(request)
    for source, (_, _, label, records) in zip(sources, DOCUMENTS, strict=True):
        source['label'] = label
        source['inventory_complete'] = label != 'Vendor Datasheet'
        if set(source['items']) != {tag for tag, _, _ in records}:
            raise ValueError(f'The fictional tag inventory could not be read from {label}.')
    if readable != pages - 1:
        raise ValueError('Expected exactly one image-only page in the fictional PDFs.')

    # Prefer the project datasheet when both references list the same field.
    references = {}
    for row in fields['reference']:
        references.setdefault((row['tag'], row['field'], row['basis']), row)
    project = [row for row in fields['reference'] if row['source'] == 'R1']
    vendor = [row for row in fields['reference'] if row['source'] == 'R2']
    reference_checks = []
    for pair in compare(vendor, project):
        if pair['different']:
            pair['id'] = pair['id'].replace('C', 'R', 1)
            reference_checks.append(pair)
    return {
        'sources': sources,
        'readable': readable,
        'pages': pages,
        'comparisons': compare(fields['target'], references.values()),
        'document_checks': {role: check_documents(rows) for role, rows in fields.items()},
        'reference_checks': reference_checks,
        'vendor_appendix_page': len(DOCUMENTS[2][3]) + 1,
    }


if __name__ == '__main__':
    working = Path.cwd()
    try:
        scan = run_demo(working)
        (working / 'owl-local-scan.json').write_text(json.dumps(scan, ensure_ascii=False), encoding='utf-8')
    except (OSError, ValueError, pdfium.PdfiumError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
