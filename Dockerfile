FROM node:24-alpine

LABEL org.opencontainers.image.source="https://github.com/nahueltaibo/family-flow"

ENV NODE_ENV=production FF_DATA_DIR=/app/data PORT=8071
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src src
COPY web web

# Same uid as the box's user, so it can write the mounted appdata folder.
USER 1000:1000
EXPOSE 8071
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8071/healthz || exit 1

CMD ["node", "src/server.js"]
