FROM node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9 AS node
FROM python:3.12-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/opt/eap NODE_PATH=/opt/eap/node_modules HOME=/tmp
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && apt-get update && apt-get install -y --no-install-recommends \
       libreoffice-writer libreoffice-calc libreoffice-impress poppler-utils fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*
ENV MPLBACKEND=Agg MPLCONFIGDIR=/tmp/matplotlib XDG_CACHE_HOME=/tmp/.cache
WORKDIR /opt/eap
COPY infra/artifacts/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --require-hashes -r requirements.txt
COPY infra/artifacts/package.json infra/artifacts/package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev && npm cache clean --force
COPY infra/artifacts/task.py infra/artifacts/collect.py infra/artifacts/python_task.py infra/artifacts/python_collect.py infra/artifacts/eap_office_kit.py ./
COPY apps/api/src/eap_api/resources/office_skills ./skills
RUN useradd --uid 10001 --no-create-home sandbox
USER 10001:10001
WORKDIR /work
CMD ["/bin/sleep", "600"]
