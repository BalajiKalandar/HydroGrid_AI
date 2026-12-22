# Resolve locked wheels in the already verified slim dependency layer.
FROM python:3.11-slim-bookworm AS dependencies
RUN pip install --no-cache-dir uv==0.11.16
WORKDIR /workspace/services/intelligence
COPY services/intelligence/pyproject.toml services/intelligence/uv.lock ./
RUN uv sync --locked --extra ai --extra power --extra hydraulics --python /usr/local/bin/python

# Runtime GIS wheels need native libexpat. No TLS or package-hash bypass.
FROM python:3.11-bookworm
WORKDIR /workspace/services/intelligence
COPY --from=dependencies /workspace/services/intelligence /workspace/services/intelligence
COPY --from=dependencies /usr/local/bin/uv /usr/local/bin/uv
COPY services/intelligence/app ./app
COPY services/intelligence/tests ./tests
COPY scripts /workspace/scripts
COPY data/synthetic /workspace/data/synthetic
COPY packages/contracts/tests /workspace/packages/contracts/tests
ENV PATH="/workspace/services/intelligence/.venv/bin:$PATH"
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
