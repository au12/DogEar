# syntax=docker/dockerfile:1

# 1. Build the web client and bundle the server (same output on every platform).
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY . .
RUN npm run build

# 2. Production dependencies for the target platform. better-sqlite3 and argon2
#    ship prebuilt binaries, so nothing is compiled, even when cross-building.
FROM --platform=$BUILDPLATFORM node:22-alpine AS deps
ARG TARGETARCH
WORKDIR /app
COPY package.json package-lock.json ./
RUN CPU="$([ "$TARGETARCH" = "amd64" ] && echo x64 || echo "$TARGETARCH")" \
 && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --os=linux --libc=musl --cpu="$CPU" \
 && npm cache clean --force \
 && cd node_modules/better-sqlite3 \
 && rm -rf deps src build docs \
 && find prebuilds -type f ! -name "linuxmusl-${CPU}.node" -delete \
 && cd /app/node_modules \
 && find . -type f \( -name '*.md' -o -name '*.map' -o -name '*.ts' -o -name 'CHANGELOG*' \) -delete 2>/dev/null || true

# 3. Run it.
FROM node:22-alpine
ARG VERSION=dev
LABEL org.opencontainers.image.title="DogEar" \
      org.opencontainers.image.description="Self-hosted notes you can share and edit together, kept as plain Markdown files" \
      org.opencontainers.image.source="https://github.com/au12/DogEar" \
      org.opencontainers.image.licenses="MIT"
# Security fixes released since the base image was built, then the two tools the entrypoint needs.
RUN apk upgrade --no-cache && apk add --no-cache su-exec tini
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /src/server/dist ./server/dist
COPY --from=build /src/web/dist ./web/dist
COPY package.json ./
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh
ENV NODE_ENV=production \
    DOGEAR_VERSION=${VERSION} \
    DOGEAR_CONFIG=/config \
    DOGEAR_NOTES=/notes \
    PORT=3643 \
    PUID=99 \
    PGID=100 \
    UMASK=002
EXPOSE 3643
VOLUME ["/config", "/notes"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -Y off -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1 || exit 1
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "--enable-source-maps", "server/dist/index.js"]
