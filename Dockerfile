# Stage 1: Build self-contained officecli binary
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS builder
WORKDIR /src
COPY src/ ./src/
RUN dotnet publish src/officecli/officecli.csproj \
    -c Release \
    -r linux-x64 \
    --self-contained true \
    -o /out

# Stage 2: Minimal Node.js runtime
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      libicu72 \
      libssl3 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --shell /bin/bash appuser \
    && mkdir -p /data /app/web \
    && chown -R appuser:appuser /data /app

WORKDIR /app
COPY --from=builder /out/officecli /usr/local/bin/officecli
RUN chmod +x /usr/local/bin/officecli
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
