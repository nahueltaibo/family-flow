# The mail agent runs Claude Code headless. Its native build is one self-contained binary.
FROM debian:bookworm-slim AS claude
ARG CLAUDE_VERSION=2.1.304
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && curl -fsSL https://claude.ai/install.sh | bash -s "$CLAUDE_VERSION" \
    && cp -L /root/.local/bin/claude /usr/local/bin/claude

FROM node:24-bookworm-slim

LABEL org.opencontainers.image.source="https://github.com/nahueltaibo/family-flow"

# uid 1000 has no home in the image; claude needs a writable one for its config.
ENV NODE_ENV=production FF_DATA_DIR=/app/data PORT=8071 HOME=/tmp DISABLE_AUTOUPDATER=1
WORKDIR /app

COPY --from=claude /usr/local/bin/claude /usr/local/bin/claude
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src src
COPY web web

# Same uid as the box's user, so it can write the mounted appdata folder.
USER 1000:1000
EXPOSE 8071
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8071/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["node", "src/server.js"]
