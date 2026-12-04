ARG PYTHON_IMAGE=python:3.12-slim-bullseye@sha256:411fa4dcfdce7e7a3057c45662beba9dcd4fa36b2e50a2bfcd6c9333e59bf0db
FROM ${PYTHON_IMAGE}

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DEEPSCOPE_CONFIG=/app/config.json

COPY backend/knowledge/requirements.txt /opt/deepscope/requirements.txt
RUN python -m pip install --no-cache-dir --only-binary=:all: -r /opt/deepscope/requirements.txt \
    && python -m pip check \
    && python -m pip freeze > /opt/deepscope/installed-requirements.txt \
    && python -c 'import sqlite3; from concurrent.futures import ThreadPoolExecutor; sqlite3.connect(":memory:").execute("CREATE VIRTUAL TABLE t USING fts5(body)"); pool = ThreadPoolExecutor(1); assert pool.submit(lambda: 42).result() == 42; pool.shutdown()'

WORKDIR /app/backend
EXPOSE 9766
CMD ["python", "-m", "knowledge"]
