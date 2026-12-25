# Imagen mínima para PaaS gratuitos con Docker (Fly.io, Railway, Cloud Run,
# Render con runtime Docker…). Beamup/Render usan el Procfile aunque este
# archivo exista. Solo dependencias de producción: la web sirve hls.js desde
# node_modules, así que el paquete debe venir completo.
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public
COPY manifest.json ./
COPY scripts/healthcheck.js ./scripts/healthcheck.js

USER node
EXPOSE 7000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "scripts/healthcheck.js"]

CMD ["node", "src/index.js"]
