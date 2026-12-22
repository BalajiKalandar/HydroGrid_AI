"""B4 knowledge corpus: allowlisted documents -> screened -> section-aware chunks with provenance.

Only files matched by sources.json are read; deny globs and a secret screen apply on top (a document
with a credential-like value is rejected whole and reported by rule name, never by value). Chunks
keep the document path, title, heading path, revision (content hash), source type, phases and an
approval status, with section-level overrides that mark superseded or historical material.
Chunk IDs are deterministic (uuid5 of path, heading path, ordinal and content hash), so citations
are stable across re-indexing while the cited text is unchanged.
"""
import fnmatch
import hashlib
import json
import re
from pathlib import Path
from uuid import UUID, uuid5

from ..config import ROOT

NAMESPACE = UUID('3a1b6f0e-6a0e-5b8a-9f1c-2f8d4c7e9b10')
MANIFEST = Path(__file__).with_name('sources.json')
STATUSES = ('current_approved', 'current', 'proposed', 'historical', 'superseded')
MAX_CHARS, MIN_CHARS = 1200, 200

# Rule name -> pattern. Values are never echoed; only the rule name is reported.
SECRET_RULES = {
    'anthropic_key': re.compile(r'sk-ant-[A-Za-z0-9_\-]{16,}'),
    'openai_style_key': re.compile(r'\bsk-[A-Za-z0-9]{20,}'),
    'aws_access_key': re.compile(r'\bAKIA[0-9A-Z]{16}\b'),
    'private_key_block': re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----'),
    'url_with_credentials': re.compile(r'\b[a-z][a-z0-9+.-]*://[^\s:/@]+:[^\s/@]{3,}@'),
    'assigned_secret': re.compile(r'(?i)\b[A-Z0-9_]*(?:PASSWORD|SECRET|API_KEY|TOKEN)[A-Z0-9_]*\s*[:=]\s*["\']?(?!\$\{|<|your|change|set\b)[^\s"\'`]{8,}'),
}

PHASE_TERMS = {
    'P1': ('watershed', 'catchment', 'rainfall', 'reservoir', 'inflow', 'spill', 'storage', 'evaporation', 'seepage', 'flood', 'drought'),
    'P2': ('hydro', 'turbine', 'solar', 'fpv', 'generation', 'penstock', 'pumped storage', 'return pump', 'round trip'),
    'P3': ('grid', 'transformer', 'feeder', 'import', 'export', 'pcc', 'load flow', 'voltage', 'unserved', 'load shed', 'electrical'),
    'P4': ('distribution', 'treatment', 'municipal', 'irrigation', 'leak', 'pipeline', 'pressure', 'water supply', 'pumping', 'wntr'),
}


def manifest():
    return json.loads(MANIFEST.read_text(encoding='utf-8'))


def _hash(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def screen(text):
    """Names of secret rules the text trips (empty list = clean)."""
    return [name for name, rule in SECRET_RULES.items() if rule.search(text)]


def denied(rel, deny_globs):
    return any(fnmatch.fnmatch(rel, g) or fnmatch.fnmatch(Path(rel).name, g) for g in deny_globs)


def phases_for(text):
    t = text.lower()
    return sorted(p for p, terms in PHASE_TERMS.items() if any(term in t for term in terms))


def document_status(text, default):
    """ADRs and decision records declare their own status line ("superseded in part" = historical)."""
    if default != 'from_document':
        return default
    head = '\n'.join(text.splitlines()[:6]).lower()
    if 'superseded in part' in head:
        return 'historical'
    if 'superseded' in head and 'supersedes' not in head:
        return 'superseded'
    if 'status: **open' in head or 'status: open' in head or 'status: proposed' in head:
        return 'proposed'
    return 'current_approved'  # accepted ADRs and DECIDED decision records


def superseded_by(text, root):
    """Path of the record named in a 'Superseded ... by ADR nnnn' header line, if any."""
    m = re.search(r'(?i)superseded (?:in part )?by (ADR (\d{4})|DR-(\d{3}))', '\n'.join(text.splitlines()[:6]))
    if not m:
        return None
    pattern = f'docs/adr/{m.group(2)}-*.md' if m.group(2) else f'docs/decisions/DR-{m.group(3)}-*.md'
    hits = sorted(Path(root).glob(pattern))
    return hits[0].relative_to(root).as_posix() if hits else None


def _blocks(lines):
    """Paragraph/list/table/code blocks of one section, in order."""
    block, fenced = [], False
    for line in lines:
        if line.strip().startswith('```'):
            fenced = not fenced
            block.append(line)
            if not fenced:
                yield '\n'.join(block).strip()
                block = []
            continue
        if not fenced and not line.strip():
            if block:
                yield '\n'.join(block).strip()
            block = []
            continue
        block.append(line)
    if block:
        yield '\n'.join(block).strip()


def _split_long(block):
    """Split an oversized block at sentence (or table-row) boundaries; tables repeat their header."""
    if len(block) <= MAX_CHARS:
        return [block]
    lines = block.split('\n')
    if lines[0].startswith('|') and len(lines) > 2:
        header, rows, out, cur = lines[:2], lines[2:], [], []
        for row in rows:
            if cur and len('\n'.join(header + cur + [row])) > MAX_CHARS:
                out.append('\n'.join(header + cur))
                cur = []
            cur.append(row)
        return out + (['\n'.join(header + cur)] if cur else [])
    parts = re.split(r'(?<=[.;!?])\s+(?=[A-Z0-9(*`\-])', block)
    out, cur = [], ''
    for part in parts:
        while len(part) > MAX_CHARS:  # pathological sentence: hard split
            out.append((cur + ' ' + part[:MAX_CHARS]).strip())
            cur, part = '', part[MAX_CHARS:]
        if cur and len(cur) + len(part) + 1 > MAX_CHARS:
            out.append(cur)
            cur = ''
        cur = f'{cur} {part}'.strip()
    return out + ([cur] if cur else [])


def sections(text):
    """(heading_path, body_lines) for each markdown section; text before the first heading is the preamble."""
    path, body, out, fenced = [], [], [], False
    for line in text.split('\n'):
        if line.strip().startswith('```'):
            fenced = not fenced
        m = None if fenced else re.match(r'^(#{1,4})\s+(.*\S)\s*$', line)
        if m:
            out.append((list(path), body))
            level = len(m.group(1))
            path = path[:level - 1] + [''] * max(0, level - 1 - len(path)) + [m.group(2).strip()]
            path = [p for p in path if p]
            body = []
        else:
            body.append(line)
    out.append((list(path), body))
    return [(p, b) for p, b in out if any(x.strip() for x in b)]


def chunk_document(text):
    """Section-aware chunks: blocks packed up to MAX_CHARS without crossing a section boundary."""
    chunks = []
    for heading_path, body in sections(text):
        pieces, cur = [], ''
        for block in _blocks(body):
            for piece in _split_long(block):
                if cur and len(cur) + len(piece) + 2 > MAX_CHARS:
                    pieces.append(cur)
                    cur = ''
                cur = f'{cur}\n\n{piece}'.strip()
        if cur:
            if pieces and len(cur) < MIN_CHARS and len(pieces[-1]) + len(cur) + 2 <= MAX_CHARS * 1.25:
                pieces[-1] = f'{pieces[-1]}\n\n{cur}'
            else:
                pieces.append(cur)
        chunks += [(heading_path, p) for p in pieces]
    return chunks


def _override(rel, heading_path, text, overrides):
    section = heading_path[-1] if heading_path else ''
    for o in overrides:
        if o['path'] != rel:
            continue
        if 'heading_regex' in o and not any(re.search(o['heading_regex'], h) for h in heading_path):
            continue
        if 'heading_contains' in o and o['heading_contains'] not in ' / '.join(heading_path) + ' ' + section:
            continue
        if o.get('match') and o['match'].lower() not in text.lower():
            continue
        return o
    return None


def _scenario_document(path):
    """Operational scenario definitions rendered as one section per scenario (approved spec 05 data)."""
    data = json.loads(path.read_text(encoding='utf-8'))
    lines = ['# HG-001 operational scenarios', '',
             'Synthetic scenario definitions used by the simulation engine (data/synthetic/config/scenarios.json).']
    for s in data['scenarios']:
        events = '; '.join(f"{e['event_type']} on {e['target_asset_code']} from hour {e['start_offset_h']} for {e['duration_h']} h"
                           f"{' ' + json.dumps(e['parameters']) if e['parameters'] else ''}" for e in s['physical_events']) or 'none'
        lines += ['', f"## {s['scenario_id']} {s['name']}", '',
                  f"Mandatory MVP scenario: {'yes' if s['mandatory'] else 'no'}. Duration {s['duration_hours']} h from {s['default_start_utc']}. "
                  f"Initial state overrides: {json.dumps(s['initial_state']) if s['initial_state'] else 'none'}. "
                  f"Demand overrides: {json.dumps(s['demand_overrides']) if s['demand_overrides'] else 'none'}. Physical events: {events}.",
                  '', f"Expected behaviour: {s['expected_behaviour']}"]
    return '\n'.join(lines) + '\n'


def discover(root=None):
    """Allowlisted (relative path, source spec) pairs, sorted; denied files are reported, not read."""
    root = Path(root or ROOT)
    m = manifest()
    found, rejected = {}, []
    for spec in m['sources']:
        if 'generated' in spec:
            if (root / spec['path']).is_file():
                found[spec['path']] = spec
            continue
        for p in sorted(root.glob(spec['glob'])):
            rel = p.relative_to(root).as_posix()
            if not p.is_file():
                continue
            if denied(rel, m['deny_globs']):
                rejected.append({'path': rel, 'reason': 'denied_path'})
            else:
                found.setdefault(rel, spec)
    return sorted(found.items()), rejected


def build(root=None):
    """Documents and chunks (without embeddings) plus rejected sources. Deterministic for identical inputs."""
    root = Path(root or ROOT)
    m = manifest()
    documents, chunks = [], []
    found, rejected = discover(root)
    for rel, spec in found:
        path = root / rel
        raw = _scenario_document(path) if 'generated' in spec else path.read_text(encoding='utf-8-sig')
        text = raw.replace('\r\n', '\n')
        hits = screen(text)
        if hits:
            rejected.append({'path': rel, 'reason': 'secret_screen', 'rules': hits})
            continue
        content_hash = _hash(text)
        title = next((line.lstrip('#').strip() for line in text.split('\n') if line.startswith('# ')), Path(rel).stem)
        status = document_status(text, spec['status'])
        doc_superseded_by = superseded_by(text, root) if status in ('historical', 'superseded') else None
        document_id = str(uuid5(NAMESPACE, f'doc/{rel}'))
        doc_chunks = []
        for ordinal, (heading_path, body) in enumerate(chunk_document(text)):
            o = _override(rel, heading_path, body, m['section_overrides'])
            chunk_hash = _hash(body)
            heading = ' > '.join(heading_path)
            doc_chunks.append({
                'chunk_id': str(uuid5(NAMESPACE, f'chunk/{rel}/{heading}/{ordinal}/{chunk_hash}')),
                'document_id': document_id, 'ordinal': ordinal, 'section_path': heading_path,
                'section': heading_path[-1] if heading_path else title, 'text': body, 'content_hash': chunk_hash,
                'status': o['status'] if o else status, 'superseded_by': (o or {}).get('superseded_by', None if o else doc_superseded_by),
                'status_note': (o or {}).get('note'), 'phases': phases_for(heading + ' ' + body),
                'source_type': spec['source_type'], 'path': rel, 'title': title,
            })
        documents.append({
            'document_id': document_id, 'path': rel, 'title': title, 'source_type': spec['source_type'], 'status': status,
            'superseded_by': doc_superseded_by,
            'revision': content_hash[:12], 'content_hash': content_hash, 'phases': phases_for(text),
            'provenance': {'origin': 'generated_from_config' if 'generated' in spec else 'repository_file',
                           'manifest_version': m['manifest_version'], 'synthetic_case': 'HG-001'},
            'chunk_count': len(doc_chunks),
        })
        chunks += doc_chunks
    return {'manifest_version': m['manifest_version'], 'documents': documents, 'chunks': chunks, 'rejected': rejected}


def embedding_text(chunk):
    """Text that is embedded: title and heading path give a chunk its context."""
    return f"{chunk['title']} > {' > '.join(chunk['section_path'])}\n{chunk['text']}"
