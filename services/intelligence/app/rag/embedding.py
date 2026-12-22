"""Configurable local embedding providers (no paid API, no runtime download).

- fastembed (default): BAAI/bge-small-en-v1.5 ONNX on CPU, 384-d, MIT licence, baked into the image.
- hashing: deterministic lexical hashing (word unigrams and bigrams), 384-d. For tests and an offline
  fallback; labelled as lexical so it is never mistaken for a semantic model.
HG_EMBEDDING_PROVIDER selects the provider. The database schema is fixed at 384 dimensions.
"""
import hashlib
import math
import os
import re
from functools import lru_cache

DIMENSIONS = 384
FASTEMBED_MODEL = 'BAAI/bge-small-en-v1.5'
TOKEN = re.compile(r'[a-z0-9]+(?:[-_.][a-z0-9]+)*')


def tokens(text):
    return TOKEN.findall(text.lower())


class HashingEmbedder:
    name = 'hashing-lexical-v1'
    semantic = False

    def _one(self, text):
        v = [0.0] * DIMENSIONS
        words = tokens(text)
        for feature in words + [f'{a} {b}' for a, b in zip(words, words[1:])]:
            h = int.from_bytes(hashlib.blake2b(feature.encode(), digest_size=8).digest(), 'big')
            v[h % DIMENSIONS] += 1.0 if (h >> 32) & 1 else -1.0
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        return [x / n for x in v]

    def passages(self, texts):
        return [self._one(t) for t in texts]

    def queries(self, texts):
        return [self._one(t) for t in texts]


class FastEmbedder:
    name = f'fastembed:{FASTEMBED_MODEL}'
    semantic = True

    def __init__(self):
        from fastembed import TextEmbedding  # lazy: optional "rag" extra
        self.model = TextEmbedding(FASTEMBED_MODEL, cache_dir=os.getenv('HG_EMBEDDING_CACHE', '/opt/hydrogrid/models'))

    def passages(self, texts):
        return [[float(x) for x in v] for v in self.model.passage_embed(list(texts), batch_size=32)]

    def queries(self, texts):
        # bge query instruction is applied by fastembed's query_embed.
        return [[float(x) for x in v] for v in self.model.query_embed(list(texts))]


@lru_cache(maxsize=2)
def embedder(provider=None):
    provider = provider or os.getenv('HG_EMBEDDING_PROVIDER', 'fastembed')
    if provider == 'hashing':
        return HashingEmbedder()
    if provider == 'fastembed':
        return FastEmbedder()
    raise ValueError('HG_EMBEDDING_PROVIDER must be fastembed or hashing')
