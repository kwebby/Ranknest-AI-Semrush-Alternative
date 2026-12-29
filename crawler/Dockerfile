# The optional crawler in a container of its own. compose.yaml builds and starts it beside the app.
FROM python:3.13-slim-bookworm
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PLAYWRIGHT_BROWSERS_PATH=/opt/browsers \
    CRAWL4_AI_BASE_DIRECTORY=/home/crawler CRAWL4AI_TELEMETRY=0 CRAWL4AI_NO_CLOUD_NOTICE=1 LITELLM_LOCAL_MODEL_COST_MAP=True
WORKDIR /crawler
COPY requirements.txt ./
# Playwright's own Node needs libatomic1, which the slim image leaves out.
RUN pip install -r requirements.txt \
  && apt-get update && apt-get install -y --no-install-recommends libatomic1 \
  && playwright install --with-deps chromium \
  && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home crawler
COPY *.py ./
USER crawler
EXPOSE 8800
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8800/health', timeout=4)"]
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8800"]
