FROM postgrest/postgrest:v18.0@sha256:69ce4e101755c94fd8381ba9a1fc69793a1853fb53dc3482a0771da98205dcaa AS postgrest
FROM node:24-bookworm-slim
WORKDIR /milk
COPY --chown=1000:1000 package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=postgrest /bin/postgrest /usr/local/bin/postgrest
COPY --chown=1000:1000 apps/server/migrations ./apps/server/migrations
COPY --chown=1000:1000 dist ./dist
ENV NODE_ENV=production
USER 1000:1000
CMD ["node", "dist/local.mjs"]
