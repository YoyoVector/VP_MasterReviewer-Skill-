"""Bounded evidence commands for the Claude Code launcher."""

import argparse
import itertools
import json
from pathlib import Path
import re
import subprocess
import sys

import pypdfium2 as pdfium
from review import cli_rectangle

TEXT_TYPES = {'.txt', '.log', '.csv', '.tsv', '.md', '.xml', '.json'}
INDEX = Path('owl-inputs.json')
READ_LOG = Path('owl-evidence-read')


def preflight(request):
    sources = {}
    for role, prefix in (('targets', 'T'), ('references', 'R')):
        for item in request[role]:
            root = Path(item).resolve(strict=True)
            files = [root] if root.is_file() else sorted(
                (file.resolve() for file in root.rglob('*') if file.is_file()
                 and file.suffix.lower() in TEXT_TYPES | {'.pdf'} and file.resolve().is_relative_to(root)),
                key=lambda file: str(file).casefold())
            if not files:
                raise ValueError(f'No readable PDFs or text documents in {root.name}.')
            for file in files:
                if file.suffix.lower() == '.pdf':
                    with pdfium.PdfDocument(str(file)) as document:
                        if not len(document):
                            raise ValueError(f'The PDF {file.name} has no pages.')
                elif file.suffix.lower() in TEXT_TYPES:
                    with file.open('rb') as stream:
                        if not stream.read(1):
                            raise ValueError(f'The source {file.name} is empty.')
                else:
                    raise ValueError(f'Claude evidence supports PDF and text, not {file.suffix or "this file type"}.')
                number = sum(key.startswith(prefix) for key in sources) + 1
                sources[f'{prefix}{number}'] = str(file)
    INDEX.write_text(json.dumps(sources, ensure_ascii=False), encoding='utf-8')


def register_evidence(alias):
    with READ_LOG.open('a', encoding='utf-8') as stream:
        stream.write(alias + '\n')


def main():
    request = json.loads(Path('request.json').read_text(encoding='utf-8'))
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('preflight')
    commands.add_parser('files')

    for command in ('inspect', 'extract', 'crop', 'text'):
        tool = commands.add_parser(command)
        tool.add_argument('source', help='Local source alias, for example T1 or R1.')
        if command == 'inspect':
            tool.add_argument('--pages')
            tool.add_argument('--find', action='append', default=[])
        if command in ('extract', 'crop'):
            tool.add_argument('page', type=int)
            if command == 'crop':
                tool.add_argument('output')
            tool.add_argument('--region', required=True, type=cli_rectangle)
        if command == 'text':
            tool.add_argument('--start', type=int, default=1)
            tool.add_argument('--encoding', choices=('utf-8-sig', 'big5', 'utf-16'), default='utf-8-sig')

    args = parser.parse_args()
    try:
        if args.command == 'preflight':
            preflight(request)
            return 0
        sources = json.loads(INDEX.read_text(encoding='utf-8'))
        if args.command == 'files':
            for alias, file in sources.items():
                print(f'{alias}: {Path(file).name}')
            return 0
        if args.source not in sources:
            raise ValueError('Use a source alias listed by the files command.')
        file = Path(sources[args.source])
        if args.command == 'text':
            if file.suffix.lower() not in TEXT_TYPES:
                raise ValueError('This command reads text files. For PDF use inspect, extract or crop.')
            if args.start < 1:
                raise ValueError('Line numbers start at 1.')
            with file.open(encoding=args.encoding, errors='replace') as stream:
                lines = itertools.islice(stream, args.start - 1, args.start + 15)
                excerpt = ''.join(f'{number}: {line}' for number, line in enumerate(lines, args.start))[:1100]
                print(excerpt)
                if excerpt.strip():
                    register_evidence(args.source)
            return 0
        if file.suffix.lower() != '.pdf':
            raise ValueError('This command requires a PDF source.')

        command = [sys.executable, '-X', 'utf8', str(Path(__file__).with_name('review.py')), args.command, str(file)]
        if args.command == 'inspect':
            if args.pages:
                command.extend(['--pages', args.pages])
            for term in args.find[:4]:
                command.extend(['--find', term])
            command.extend(['--limit', '20'])
        else:
            command.append(str(args.page))
            if args.command == 'crop':
                if not re.fullmatch(r'[\w-]{1,96}\.png', args.output, re.ASCII):
                    raise ValueError('Use a new PNG filename in the current review folder.')
                if Path(args.output).exists():
                    raise ValueError('Use a new PNG filename to preserve existing files.')
                command.append(args.output)
            left, top, right, bottom = args.region
            if (right - left) * (bottom - top) > 0.55:
                raise ValueError('Select the relevant portion of the page for the evidence excerpt.')
            command.extend(['--region', ','.join(map(str, args.region))])
            if args.command == 'extract':
                command.extend(['--limit', '1100'])
        if args.command == 'crop':
            result = subprocess.run(command, check=False)
            meaningful = Path(args.output).is_file()
        else:
            result = subprocess.run(command, check=False, stdout=subprocess.PIPE)
            output = result.stdout.decode('utf-8', errors='replace')
            print(output, end='')
            meaningful = bool(output.strip()) and (
                args.command == 'extract' or bool(json.loads(output).get('matches')))
        if not result.returncode and meaningful:
            register_evidence(args.source)
        return result.returncode
    except (OSError, ValueError, pdfium.PdfiumError) as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
