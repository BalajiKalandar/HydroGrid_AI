"""Intelligence side of the knowledge index: incremental corpus delivery and query embedding.

The API owns persistence (pgvector + full-text search). It sends the index keys it already holds; only
documents whose key changed are re-chunked into embeddings, so re-indexing an unchanged corpus is a
no-op and is idempotent. The index key covers the document text, the chunk statuses (manifest
overrides), the chunker version and the embedding model, so any of those changing forces re-embedding.
"""
import hashlib
import json

from .corpus import build, embedding_text
from .embedding import DIMENSIONS, embedder

CHUNKER_VERSION = 'sections-v1'


def index_key(document, chunks, model_name):
    payload = json.dumps([document['content_hash'], CHUNKER_VERSION, model_name,
                          [(c['chunk_id'], c['status'], c['superseded_by']) for c in chunks]], sort_keys=True)
    return hashlib.sha256(payload.encode()).hexdigest()


def corpus_delta(known, provider=None):
    """Documents whose index key differs from `known` ({document_id: index_key}) with embedded chunks."""
    model = embedder(provider)
    corpus = build()
    by_doc = {}
    for c in corpus['chunks']:
        by_doc.setdefault(c['document_id'], []).append(c)
    current, changed, unchanged = [], [], []
    for d in corpus['documents']:
        chunks = by_doc.get(d['document_id'], [])
        key = index_key(d, chunks, model.name)
        current.append(d['document_id'])
        if known.get(d['document_id']) == key:
            unchanged.append(d['document_id'])
            continue
        vectors = model.passages([embedding_text(c) for c in chunks]) if chunks else []
        changed.append({**d, 'index_key': key, 'embedding_model': model.name,
                        'chunks': [{k: c[k] for k in ('chunk_id', 'ordinal', 'section_path', 'section', 'text', 'content_hash',
                                                       'status', 'superseded_by', 'status_note', 'phases', 'source_type')}
                                   | {'embedding': [round(x, 7) for x in v]} for c, v in zip(chunks, vectors)]})
    return {'manifest_version': corpus['manifest_version'], 'chunker_version': CHUNKER_VERSION,
            'embedding': {'model': model.name, 'dimensions': DIMENSIONS, 'semantic': model.semantic},
            'current_document_ids': current, 'unchanged_document_ids': unchanged, 'changed': changed,
            'rejected': corpus['rejected']}


def embed_queries(texts, provider=None):
    model = embedder(provider)
    return {'model': model.name, 'dimensions': DIMENSIONS, 'vectors': [[round(x, 7) for x in v] for v in model.queries(texts)]}
