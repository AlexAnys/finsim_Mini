FROM node:22-alpine AS base

# === deps stage: install all dependencies ===
FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm config set registry https://registry.npmmirror.com
# Prisma's postinstall fetches its engines (~16MB) from binaries.prisma.sh, outside China. From the server in
# daytime that download is slow and sometimes reset (2026-12-20: ECONNRESET, staging failed), and it happens
# whenever this layer is rebuilt (lockfile change, new base image, cleared cache). The same files from
# npmmirror took 0.4s instead of 15s; the CLI still checks their sha256.
ENV PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma
RUN npm ci

# === builder stage: build the Next.js app ===
FROM base AS builder
WORKDIR /app
# No commit SHA in the image: compose injects APP_GIT_SHA at runtime, so an identical
# tree reuses the staging-built layers instead of rebuilding for production.
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# prisma generate fetches engines too; ENV does not carry over from deps (2026-12-22: ECONNRESET, twice).
ENV PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma
RUN npx prisma generate
RUN npm run build

# Keep the exact lockfile production dependency tree, including Prisma CLI/OCR workers.
FROM builder AS production-deps
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
# The deploy target is in mainland China; the default Alpine CDN can stall long
# enough to hit the GitHub Actions timeout while installing OCR runtime deps.
# Alpine 3.25 (node:22-alpine since 2026-12-09) lists https://cdn.alpinelinux.org/v3.25/main rather
# than https://dl-cdn.alpinelinux.org/alpine/..., so any listed host is rewritten to the mirror. A
# stalled download fails after 10 minutes instead of holding the server's build lock for hours.
RUN sed -i -E 's#^https?://[^/]+(/alpine)?/#https://mirrors.aliyun.com/alpine/#' /etc/apk/repositories \
  && timeout 600 apk add --no-cache poppler-utils
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 -G nodejs nextjs

# Layer 1: public assets（仅 public/ 内容变才变）
COPY --from=builder /app/public ./public

# Layer 2: lockfile-pinned production dependencies, Prisma CLI and generated client
COPY --from=production-deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/.prisma ./node_modules/.prisma

# Layer 3: standalone 的服务端构建产物（每次 build 都变，但 ~10MB）
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone/.next ./.next

# Layer 4: standalone 入口（极小，几乎不变）
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone/server.js ./server.js
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone/package.json ./package.json

# Layer 5: 静态 chunks（每次 build 都变，~10-30MB）
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Prisma CLI and its transitive dependencies come from package-lock.json above.

# Layer 7: prisma schema（仅 schema/migration 变才变）— migrate deploy 需要
COPY --from=builder /app/prisma ./prisma
# One-off root maintenance process only; the app still runs as nextjs.
COPY --from=builder /app/scripts/ops/migrate-text-ai-settings.mjs ./scripts/ops/migrate-text-ai-settings.mjs
COPY --from=builder /app/lib/ai/text-model-policy.json ./lib/ai/text-model-policy.json

USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["sh", "-c", "npx prisma migrate deploy && node server.js"]
