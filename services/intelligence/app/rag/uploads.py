"""Chunks and passage embeddings for uploaded files (CSV, JSON, GeoJSON, text-layer PDF). Content is user-supplied and
unverified: it is never merged into the approved knowledge corpus and never sent to the assistant."""
import base64
import csv
import io
import json

from .corpus import chunk_document
from .embedding import embedder

TEXT_KINDS = ('csv', 'json', 'geojson', 'pdf')
MAX_CHUNKS = 200
MAX_PDF_PAGES = 300


def _pdf_text(raw):
    """Text layer only (no OCR): one section per page. Encrypted or image-only PDFs yield no text."""
    from pypdf import PdfReader  # lazy: optional "rag" extra
    reader = PdfReader(io.BytesIO(raw))
    if reader.is_encrypted:
        raise ValueError('encrypted PDF')
    pages = []
    for i, page in enumerate(reader.pages[:MAX_PDF_PAGES]):
        text = ' '.join((page.extract_text() or '').split())
        if text:
            pages.append(f'## Page {i + 1}\n\n{text}')
    return '\n\n'.join(pages)


def _text(kind, raw):
    if kind == 'pdf':
        return _pdf_text(raw)
    s = raw.decode('utf-8').lstrip('\ufeff')
    if kind == 'csv':
        rows = list(csv.reader(io.StringIO(s)))
        if not rows:
            return ''
        header, body = rows[0], rows[1:]
        # One line per row, "column: value", grouped in blocks of 20 rows so chunks stay readable.
        blocks = ['Columns: ' + ', '.join(header)]
        for i in range(0, len(body), 20):
            blocks.append('\n'.join('; '.join(f'{h}: {v}' for h, v in zip(header, r)) for r in body[i:i + 20]))
        return '\n\n'.join(blocks)
    return json.dumps(json.loads(s), indent=1, ensure_ascii=False)


def upload_chunks(kind, filename, content_b64, provider=None):
    if kind not in TEXT_KINDS:
        return {'model': None, 'chunks': [], 'truncated': False}
    text = _text(kind, base64.b64decode(content_b64))
    pieces = [body for _, body in chunk_document(f'# {filename}\n\n{text}')]
    truncated = len(pieces) > MAX_CHUNKS
    pieces = pieces[:MAX_CHUNKS]
    model = embedder(provider)
    vectors = model.passages([f'{filename}\n{p}' for p in pieces]) if pieces else []
    return {'model': model.name, 'truncated': truncated,
            'chunks': [{'ordinal': i, 'text': p, 'embedding': [round(x, 7) for x in v]} for i, (p, v) in enumerate(zip(pieces, vectors))]}
