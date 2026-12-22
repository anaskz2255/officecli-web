# Fast Docker build: download the prebuilt self-contained officecli Linux x64 binary
# instead of compiling .NET 10 with trimming on Render's low-memory free tier.
FROM node:22-bookworm-slim

ARG OFFICECLI_VERSION=v1.0.165

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      libicu72 \
      libssl3 \
    && rm -rf /var/lib/apt/lists/* \
    && (curl -fsSL "https://github.com/iOfficeAI/OfficeCLI/releases/download/${OFFICECLI_VERSION}/officecli-linux-x64" -o /usr/local/bin/officecli \
        || curl -fsSL "https://d.officecli.ai/releases/download/${OFFICECLI_VERSION}/officecli-linux-x64" -o /usr/local/bin/officecli) \
    && chmod +x /usr/local/bin/officecli \
    && /usr/local/bin/officecli --version \
    && useradd --create-home --shell /bin/bash appuser \
    && mkdir -p /data /app/web \
    && chown -R appuser:appuser /data /app

WORKDIR /app
COPY --chown=appuser:appuser web/ /app/web/

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    OFFICECLI_BIN=/usr/local/bin/officecli \
    OFFICECLI_WEB_DATA_DIR=/data

USER appuser
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/healthz || exit 1

CMD ["node", "/app/web/server.mjs"]
