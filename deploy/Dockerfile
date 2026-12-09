# syntax=docker/dockerfile:1.7

FROM node:24-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

FROM node:24-slim AS prod-deps

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-slim AS runtime

ENV NODE_ENV=production \
    HOME=/home/hooman \
    HOOMAN_HOME=/home/hooman/.hooman \
    HOOMAN_CONSOLE_HOST=0.0.0.0 \
    HOOMAN_CONSOLE_PORT=4173

RUN apt-get update \
    && apt-get install --yes --no-install-recommends \
      ca-certificates \
      curl \
      tini \
    && rm -rf /var/lib/apt/lists/* \
    && groupmod --new-name hooman node \
    && usermod --login hooman --home /home/hooman --move-home node

WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY package.json LICENSE README.md ./

RUN mkdir -p /home/hooman/.hooman /workspace \
    && chown -R hooman:hooman /home/hooman /workspace /app \
    && chmod +x /app/dist/cli.js \
    && ln -s /app/dist/cli.js /usr/local/bin/hooman

USER hooman
WORKDIR /workspace

EXPOSE 4173

VOLUME ["/home/hooman/.hooman", "/workspace"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD sh -c 'code=$(curl -sS -o /dev/null -w "%{http_code}" http://127.0.0.1:4173/api/overview); [ "$code" = "200" ] || [ "$code" = "401" ]'

ENTRYPOINT ["/usr/bin/tini", "--", "node", "/app/dist/cli.js"]
CMD ["cockpit", "--no-open", "--port", "4173"]
