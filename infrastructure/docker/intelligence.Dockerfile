# Resolve locked wheels in the already verified slim dependency layer.
FROM python:3.11-slim-bookworm AS dependencies
RUN pip install --no-cache-dir uv==0.11.16
WORKDIR /workspace/services/intelligence
COPY services/intelligence/pyproject.toml services/intelligence/uv.lock ./
RUN uv sync --locked --extra ai --extra power --extra hydraulics --extra rag --python /usr/local/bin/python
# B4: bake the local embedding model into the image (MIT-licensed BAAI/bge-small-en-v1.5, ONNX, 384-d).
# Runtime is offline (HF_HUB_OFFLINE=1): no model download, no external embedding API.
RUN .venv/bin/python -c "from fastembed import TextEmbedding; TextEmbedding('BAAI/bge-small-en-v1.5', cache_dir='/opt/hydrogrid/models')"

# Runtime GIS wheels need native libexpat. No TLS or package-hash bypass.
FROM python:3.11-bookworm
WORKDIR /workspace/services/intelligence
COPY --from=dependencies /workspace/services/intelligence /workspace/services/intelligence
COPY --from=dependencies /usr/local/bin/uv /usr/local/bin/uv
COPY --from=dependencies /opt/hydrogrid/models /opt/hydrogrid/models
COPY services/intelligence/app ./app
COPY services/intelligence/tests ./tests
COPY scripts /workspace/scripts
COPY data/synthetic /workspace/data/synthetic
COPY packages/contracts/tests /workspace/packages/contracts/tests
# B4 knowledge corpus: only the allowlisted documentation (see app/rag/sources.json); .env* is dockerignored.
COPY docs /workspace/docs
COPY AGENTS.md README.md ROADMAP.md /workspace/
ENV PATH="/workspace/services/intelligence/.venv/bin:$PATH" HG_EMBEDDING_CACHE=/opt/hydrogrid/models HF_HUB_OFFLINE=1
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
