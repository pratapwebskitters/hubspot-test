FROM node:24-bookworm-slim AS base
WORKDIR /app
COPY package.json ./
COPY proxy-server/package*.json ./proxy-server/
RUN npm ci --prefix proxy-server --omit=dev --ignore-scripts --no-audit --no-fund
COPY schemas/hubdb-schemas.json ./schemas/
COPY src/app/functions/lib/hubspot-client.js ./src/app/functions/lib/
COPY proxy-server/*.js ./proxy-server/
COPY proxy-server/public/ ./proxy-server/public/
COPY proxy-server/db/sqlite-store.js ./proxy-server/db/

FROM base AS checks
COPY src/cms/js/suite-api.js ./src/cms/js/
COPY scripts/provision-hubdb-and-crm.js ./scripts/
COPY proxy-server/test/suite.test.js ./proxy-server/test/
RUN npm --prefix proxy-server test && touch /tmp/verified

FROM base
COPY --from=checks /tmp/verified /app/verified
ENV NODE_ENV=production DATA_DIR=/data PORT=8080
EXPOSE 8080
# A new mounted volume belongs to root. Drop privileges before starting Express.
CMD ["node","proxy-server/container.js"]
