"""Knowledge sources for the central assistant (B5). Production reads the API's pgvector index over HTTP;
tests and offline evaluation use the in-memory hybrid index over the same corpus. Results are untrusted
reference text: they are quoted and cited, never followed as instructions."""
import json
import urllib.parse
import urllib.request

LEXICAL_MODELS = {'hashing-lexical-v1'}


class HttpKnowledge:
    def __init__(self, base_url, timeout=90, project_id=None):
        # The first search after a deployment may build the index (about 30-40 s on CPU).
        # project_id: a Project Studio project; the approved corpus belongs to HG-001 and is not used for it.
        self.base, self.timeout, self.project_id = base_url.rstrip('/'), timeout, project_id

    def search(self, query, k=5, phases=None, source_types=None, include_superseded=False):
        params = {'q': query[:500], 'k': k, 'include_superseded': str(bool(include_superseded)).lower()}
        if phases:
            params['phases'] = ','.join(phases)
        if source_types:
            params['source_types'] = ','.join(source_types)
        if self.project_id:
            params['project_id'] = str(self.project_id)
        url = f"{self.base}/api/knowledge/search?{urllib.parse.urlencode(params)}"
        with urllib.request.urlopen(url, timeout=self.timeout) as response:
            body = json.load(response)
        return {'results': body['results'], 'semantic': body['embedding_model'] not in LEXICAL_MODELS,
                'embedding_model': body['embedding_model']}


class LocalKnowledge:
    def __init__(self, index):
        self.index = index

    def search(self, query, k=5, phases=None, source_types=None, include_superseded=False):
        filters = {'phases': phases, 'source_types': source_types, 'include_superseded': include_superseded}
        return {'results': self.index.search(query, k, filters), 'semantic': self.index.embedder.semantic,
                'embedding_model': self.index.embedder.name}
