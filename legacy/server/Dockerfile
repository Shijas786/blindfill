FROM node:22-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY web/chain.js web/evidence.json ./web/
COPY web/js/network.js ./web/js/
COPY scripts/lib.mjs ./scripts/
COPY legacy/server/*.mjs ./legacy/server/
USER node
CMD ["node", "legacy/server/index.mjs"]
