FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY next.config.ts postcss.config.mjs tsconfig.json ./
COPY src ./src
COPY public ./public
COPY scripts/setup.ts scripts/setup-lib.ts ./scripts/
RUN ./node_modules/.bin/esbuild scripts/setup.ts --bundle --platform=node --target=node24 --outfile=/app/setup.cjs
RUN npm run build

FROM node:24-bookworm-slim AS app
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 DATABASE_PATH=/data/reelspace.sqlite
RUN install -d -m 0700 -o node -g node /data
COPY --from=build --chown=node:node /app/setup.cjs ./
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
COPY --chown=node:node scripts/backup.mjs ./scripts/backup.mjs
COPY --chown=node:node src/server/catalog-retention.ts ./src/server/catalog-retention.ts
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","server.js"]
