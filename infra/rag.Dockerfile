FROM ghcr.io/astral-sh/uv:0.13.7@sha256:96f40d3904aad8d0bd010539001d36c8e2188b981e1334471a90c4a1d93bb490 AS uv
FROM python:3.12-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df
COPY --from=uv /uv /usr/local/bin/uv
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 UV_LINK_MODE=copy
ENV OMP_NUM_THREADS=2 DOCLING_NUM_THREADS=2 TOKENIZERS_PARALLELISM=false
ENV PYTHON_DOTENV_DISABLED=1 HF_HOME=/var/cache/eap/models
RUN apt-get update \
    && apt-get install --no-install-recommends -y libglib2.0-0 libgomp1 git \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY apps/rag/pyproject.toml apps/rag/uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
COPY apps/rag/src ./src
RUN uv sync --locked --no-dev --no-editable \
    && useradd --uid 10001 --create-home eap \
    && mkdir -p /var/lib/eap/knowledge /var/lib/eap/rag /var/cache/eap/models \
    && chown 10001:10001 /var/lib/eap/knowledge /var/lib/eap/rag /var/cache/eap/models
USER 10001:10001
CMD ["/app/.venv/bin/python", "-m", "uvicorn", "eap_rag.main:app", "--host", "0.0.0.0", "--port", "8040", "--workers", "1"]
