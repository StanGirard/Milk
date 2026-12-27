# Official multi-arch static build, v18.0 (linux/amd64 and linux/arm64).
FROM postgrest/postgrest:v18.0@sha256:69ce4e101755c94fd8381ba9a1fc69793a1853fb53dc3482a0771da98205dcaa AS postgrest

FROM node:24-bookworm-slim AS build
WORKDIR /milk
COPY package.json package-lock.json tsconfig.json LICENSE ./
COPY scripts ./scripts
COPY apps ./apps
COPY packages ./packages
COPY examples ./examples
RUN npm ci && npm run build

FROM node:24-bookworm-slim AS production
WORKDIR /milk
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=postgrest /bin/postgrest /usr/local/bin/postgrest
COPY --from=build /milk/dist ./dist
COPY --from=build /milk/apps/server/migrations ./apps/server/migrations
COPY --from=build /milk/examples/registry ./examples/registry
ENV NODE_ENV=production PORT=3000 POSTGREST_BIN=/usr/local/bin/postgrest
USER 1000:1000
RUN postgrest --version && test -s dist/server.mjs && test -s dist/cli.mjs \
    && test -s dist/web/index.html && test -s dist/sdk.js && test -s dist/milk-cli.tgz \
    && test -s dist/starters/pistes.json && test -s dist/starters/signal.json && test -s dist/starters/point-du-matin.json \
    && test -s apps/server/migrations/001_metadata.sql && test -s examples/registry/registry.json
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=6 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz',{redirect:'error'}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/server.mjs"]
