FROM python:3.11-slim-bookworm
RUN pip install --no-cache-dir uv==0.11.16
WORKDIR /workspace/services/intelligence
COPY services/intelligence/pyproject.toml services/intelligence/uv.lock ./
RUN uv sync --locked --python /usr/local/bin/python
COPY services/intelligence/app ./app
COPY services/intelligence/tests ./tests
COPY scripts /workspace/scripts
COPY data/synthetic /workspace/data/synthetic
COPY packages/contracts/tests /workspace/packages/contracts/tests
ENV PATH="/workspace/services/intelligence/.venv/bin:$PATH"
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
