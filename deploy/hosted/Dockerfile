ARG NODE_IMAGE=node:22-bookworm-slim
ARG PYTHON_IMAGE=python:3.12-slim-bookworm
FROM ${NODE_IMAGE} AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts postcss.config.js tailwind.config.js ./
COPY scripts/check-node-version.mjs scripts/check-motion-tokens.mjs scripts/check-morphology-lessons.mjs scripts/check-course-catalog.mjs scripts/
COPY src/ src/
COPY mobile/runtime/encoding.ts mobile/runtime/encoding.ts
COPY public/ public/
COPY data/morphology-practice.json data/course-catalog.json data/offline-dictionary-license.txt data/
RUN node scripts/check-node-version.mjs && npm run build

FROM ${PYTHON_IMAGE} AS runtime
USER root
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOME=/tmp \
    VOCAB_RESOURCE_DIR=/app \
    VOCAB_HOST_ROOT=/state

# Do not depend on optional third-party package feeds in development base images.
RUN printf '%s\n' 'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] https://deb.debian.org/debian bookworm main' 'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] https://deb.debian.org/debian-security bookworm-security main' > /tmp/vocab-debian.list \
    && apt-get -o Dir::Etc::sourcelist=/tmp/vocab-debian.list -o Dir::Etc::sourceparts=- update \
    && apt-get -o Dir::Etc::sourcelist=/tmp/vocab-debian.list -o Dir::Etc::sourceparts=- install -y --no-install-recommends \
        ffmpeg poppler-utils tesseract-ocr tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 vocab \
    && useradd --uid 10001 --gid 10001 --no-create-home vocab \
    && install -d -m 0750 -o vocab -g vocab /state
COPY requirements.txt ./
COPY deploy/hosted/requirements.txt ./requirements-hosted.txt
RUN pip install --no-cache-dir -r requirements.txt -r requirements-hosted.txt

COPY LICENSE ./
COPY api/ api/
COPY hosted/ hosted/
COPY tools/pdf_to_markdown.py tools/pdf_to_markdown.py
COPY desktop/data.py desktop/data.py
COPY data/ data/
COPY deploy/hosted/start.py deploy/hosted/state_archive.py /opt/hosted/
# Exported snapshots may have a private umask. These are solely public code/seed files.
RUN chmod -R a+rX /app /opt/hosted

USER 10001:10001
EXPOSE 8000
CMD ["python", "/opt/hosted/start.py"]

FROM runtime AS prebuilt
COPY --chown=10001:10001 dist/ dist/
RUN test -s dist/index.html && test -s dist/sw.js && test -s dist/.vite/manifest.json

FROM runtime AS production
COPY --from=frontend --chown=10001:10001 /build/dist/ dist/
