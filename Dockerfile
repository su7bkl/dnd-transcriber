# ---- build deps ----
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
# Если нет lockfile (npm install ещё не делался), npm всё равно отработает.
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

# ---- runtime ----
FROM node:20-alpine
# ffmpeg + кэш для сертификатов
RUN apk add --no-cache ffmpeg ca-certificates tini \
 && update-ca-certificates

ENV NODE_ENV=production \
    PORT=3000 \
    CHUNK_SECONDS=120 \
    MAX_UPLOAD_MB=500

WORKDIR /app

# prod-зависимости
COPY --from=deps /app/node_modules ./node_modules

# исходники (минимально нужные)
COPY package.json ./
COPY server.js ./
COPY chunker.js ./
COPY transcriber.js ./
COPY prompt.js ./
COPY glossary.js ./
COPY jobs.js ./
COPY public ./public

# хранилище аплоадов/чанков
RUN mkdir -p /app/uploads && chown -R node:node /app
USER node

EXPOSE 3000

# tini = корректный PID 1, ловит сигналы и зомби от ffmpeg
ENTRYPOINT ["/sbin/tini","--"]
CMD ["node","server.js"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
