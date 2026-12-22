"""Hybrid retrieval: vector (cosine) and keyword (BM25) rankings fused by reciprocal rank (k=60),
with metadata filters. Superseded material is excluded unless asked for, and is always labelled.

The API runs the same fusion in SQL over pgvector + PostgreSQL full-text search (production path);
this in-memory index serves tests and offline evaluation. Retrieved text is untrusted data.
"""
import math
from collections import Counter

from .corpus import embedding_text
from .embedding import tokens

RRF_K = 60
CANDIDATES = 40
DEFAULT_STATUSES = ('current_approved', 'current', 'proposed', 'historical')
# Approved, current material outranks historical or superseded text on equal relevance (all stay labelled).
# Multiplies a reciprocal-rank-fusion score, whose values differ little between ranks (1/61 vs 1/80), so these
# are tie-breakers: a strongly relevant historical/superseded chunk still surfaces when it is requested.
STATUS_WEIGHT = {'current_approved': 1.0, 'current': 0.97, 'proposed': 0.95, 'historical': 0.92, 'superseded': 0.88}


def matches(chunk, filters):
    f = filters or {}
    statuses = f.get('statuses') or (DEFAULT_STATUSES + (('superseded',) if f.get('include_superseded') else ()))
    if chunk['status'] not in statuses:
        return False
    if f.get('source_types') and chunk['source_type'] not in f['source_types']:
        return False
    if f.get('phases') and not set(f['phases']) & set(chunk['phases']):
        return False
    if f.get('path_prefix') and not chunk['path'].startswith(f['path_prefix']):
        return False
    return True


def citation(chunk, **scores):
    return {'chunk_id': chunk['chunk_id'], 'document_id': chunk['document_id'], 'path': chunk['path'], 'title': chunk['title'],
            'section': chunk['section'], 'section_path': chunk['section_path'], 'source_type': chunk['source_type'],
            'status': chunk['status'], 'superseded_by': chunk.get('superseded_by'), 'status_note': chunk.get('status_note'),
            'phases': chunk['phases'], 'revision': chunk.get('revision'), 'text': chunk['text'], **scores}


class MemoryIndex:
    def __init__(self, corpus, embedder):
        self.embedder = embedder
        revisions = {d['document_id']: d['revision'] for d in corpus['documents']}
        self.chunks = [{**c, 'revision': revisions[c['document_id']]} for c in corpus['chunks']]
        self.vectors = embedder.passages([embedding_text(c) for c in self.chunks])
        self.tf = [Counter(tokens(f"{c['section']} {c['text']}")) for c in self.chunks]
        self.len = [sum(t.values()) for t in self.tf]
        self.avg = sum(self.len) / max(1, len(self.len))
        df = Counter(w for t in self.tf for w in t)
        n = len(self.chunks)
        self.idf = {w: math.log(1 + (n - d + 0.5) / (d + 0.5)) for w, d in df.items()}

    def _bm25(self, i, q):
        tf, score = self.tf[i], 0.0
        for w in q:
            if w in tf:
                score += self.idf[w] * tf[w] * 2.2 / (tf[w] + 1.2 * (0.25 + 0.75 * self.len[i] / self.avg))
        return score

    def search(self, query, k=6, filters=None):
        allowed = [i for i, c in enumerate(self.chunks) if matches(c, filters)]
        qv = self.embedder.queries([query])[0]
        cos = {i: sum(a * b for a, b in zip(qv, self.vectors[i])) for i in allowed}
        q = set(tokens(query))
        kw = {i: s for i in allowed if (s := self._bm25(i, q)) > 0}
        vrank = {i: r for r, i in enumerate(sorted(cos, key=lambda i: (-cos[i], i))[:CANDIDATES], 1)}
        krank = {i: r for r, i in enumerate(sorted(kw, key=lambda i: (-kw[i], i))[:CANDIDATES], 1)}
        fused = {i: STATUS_WEIGHT[self.chunks[i]['status']] * ((1 / (RRF_K + vrank[i]) if i in vrank else 0)
                                                                + (1 / (RRF_K + krank[i]) if i in krank else 0))
                 for i in set(vrank) | set(krank)}
        best = sorted(fused, key=lambda i: (-fused[i], self.chunks[i]['chunk_id']))[:k]
        return [citation(self.chunks[i], score=round(fused[i], 6), vector_similarity=round(cos[i], 6),
                         keyword_score=round(kw.get(i, 0.0), 6)) for i in best]
