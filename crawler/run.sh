#!/usr/bin/env bash
# Runs the crawler by hand; the launcher (scripts/start.mjs) normally does this. The first run installs
# the Python packages and Chromium. Set SIDECAR_TOKEN to the app's CRAWL_SERVICE_TOKEN (README.md).
set -euo pipefail
cd "$(dirname "$0")"

PORT="${CRAWLER_PORT:-8800}"

if [ ! -d ".venv" ]; then
  echo "Installing the crawler (once, about 2 minutes)…"
  python3 -m venv .venv
  ./.venv/bin/pip install --upgrade pip
  ./.venv/bin/pip install -r requirements.txt
  ./.venv/bin/crawl4ai-setup   # downloads Chromium
fi

echo "Crawler on http://localhost:${PORT} (for the app: CRAWL_SERVICE_URL=http://localhost:${PORT})"
# As the launcher does: no usage reports, no advert in the log, no download of price lists it never uses.
export CRAWL4AI_TELEMETRY=0 CRAWL4AI_NO_CLOUD_NOTICE=1 LITELLM_LOCAL_MODEL_COST_MAP=True
# --reload: a change to the Python files is picked up without a restart.
exec ./.venv/bin/uvicorn app:app --host 127.0.0.1 --port "${PORT}" --reload
