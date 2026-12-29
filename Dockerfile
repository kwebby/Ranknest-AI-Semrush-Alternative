# RanknestAI in a container. compose.yaml builds and starts it, together with the crawler.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json ./
COPY scripts ./scripts
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN npm ci --prefix frontend --no-audit --no-fund
COPY frontend ./frontend
RUN node scripts/build.mjs

FROM node:22-bookworm-slim
# Chromium prints the PDFs.
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-cjk fonts-noto-color-emoji tini \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json LICENSE NOTICE THIRD-PARTY-NOTICES.md ./
COPY scripts ./scripts
COPY --from=build /app/frontend/.next/standalone ./frontend/.next/standalone
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
# It listens on every address inside the container. Who can reach that is decided where the port is published, and
# compose.yaml publishes it to this computer only.
# Chromium's own sandbox needs rights a container doesn't have. It only ever opens the app's own report pages, with
# their scripts off and no way out to the internet.
ENV RANKNEST_CONTAINER=1 RANKNEST_LISTEN=0.0.0.0 RANKNEST_HOME=/data RANKNEST_CHROME_PATH=/usr/bin/chromium RANKNEST_CHROME_NO_SANDBOX=1
EXPOSE 7171
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.RANKNEST_PORT || 7171}/api/launcher`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["tini", "--"]
CMD ["node", "scripts/start.mjs"]
