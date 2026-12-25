FROM node:24-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
ENV BIND_HOST=0.0.0.0

FROM runtime AS service
ARG SERVICE
WORKDIR /app
COPY ${SERVICE}/package*.json ./
COPY ${SERVICE}/prisma ./prisma
RUN npm ci && npm run db:generate
COPY ${SERVICE}/ ./
COPY ops/seed.mjs ./
USER node
CMD ["sh","-c","npm run db:migrate && exec node server.js"]

FROM runtime AS web
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM runtime AS edge
WORKDIR /api-gateway
COPY api-gateway/package*.json ./
RUN npm ci --omit=dev
COPY api-gateway/ ./
COPY --from=web /web/dist /frontend/dist
USER node
CMD ["node","server.js"]
