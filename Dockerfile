# Official multi-arch static build, v18.0 (linux/amd64 and linux/arm64).
FROM postgrest/postgrest:v18.0@sha256:69ce4e101755c94fd8381ba9a1fc69793a1853fb53dc3482a0771da98205dcaa AS postgrest

FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /milk
# Explicit modes: a checkout made with umask 077 must run as UID 1000.
COPY --chmod=644 package.json package-lock.json ./

FROM base AS build
RUN npm ci
COPY tsconfig.json LICENSE ./
COPY scripts ./scripts
COPY apps ./apps
COPY packages ./packages
COPY examples ./examples
COPY skills ./skills
RUN npm run build && test -s dist/milk-vite.tgz && chmod -R a+rX LICENSE dist apps/server/migrations examples/registry

# npm keeps React as an optional peer of Better Auth. The server never loads it.
FROM base AS dependencies
RUN npm ci --omit=dev && cd node_modules \
    && rm -rf react react-dom scheduler @types csstype

FROM base AS production
COPY --from=postgrest /bin/postgrest /usr/local/bin/postgrest
COPY --from=dependencies /milk/node_modules ./node_modules
COPY --from=build /milk/LICENSE ./
COPY --from=build /milk/dist ./dist
COPY --from=build /milk/apps/server/migrations ./apps/server/migrations
COPY --from=build /milk/examples/registry ./examples/registry
ENV NODE_ENV=production PORT=3000 POSTGREST_BIN=/usr/local/bin/postgrest
USER 1000:1000
RUN postgrest --version && test -r package.json && test -r dist/server.mjs && test -r dist/cli.mjs \
    && test -s dist/share-font.woff2 && test -s dist/script-worker.mjs && test -s dist/web/index.html && test -s dist/sdk.js && test -s dist/milk-cli.tgz \
    && test -s dist/starters/conges.json && test -s dist/starters/dejeuner.json && test -s dist/starters/stock.json \
    && test -s dist/starters/dossiers.json && test -s dist/milk-vite.tgz \
    && test -s dist/starters/comptoir.json && test -s dist/starters/tresorerie.json \
    && test -s dist/starters/pistes.json && test -s dist/starters/signal.json && test -s dist/starters/point-du-matin.json \
    && test -r apps/server/migrations/001_metadata.sql && test -r examples/registry/registry.json
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=6 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz',{redirect:'error'}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/server.mjs"]
