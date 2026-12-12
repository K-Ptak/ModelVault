# ModelVault – wersja serwerowa (self-hosting). Obraz wieloarchitekturowy: amd64 i arm64 (np. Raspberry Pi 4/5).

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# tylko zależności potrzebne serwerowi (bez Electrona i narzędzi do budowania aplikacji)
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
# three.js do podglądu 3D w przeglądarce (ta sama wersja co w aplikacji desktopowej)
COPY scripts ./scripts
RUN mkdir /tmp/three && cd /tmp/three && npm init -y >/dev/null \
 && npm install --ignore-scripts --no-audit --no-fund "three@$(node -p "require('/app/package.json').devDependencies.three")" \
 && cp -r node_modules/three /app/node_modules/three \
 && cd /app && node scripts/vendor.js && rm -rf /app/node_modules/three /tmp/three

FROM node:22-slim
LABEL org.opencontainers.image.title="ModelVault" \
      org.opencontainers.image.description="Self-hosted 3D print model library with pricing" \
      org.opencontainers.image.source="https://github.com/K-Ptak/ModelVault" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production MV_DATA=/data MV_LIBRARY_ROOTS=/library PORT=8080
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY core ./core
COPY server ./server
COPY renderer ./renderer
COPY --from=build /app/renderer/vendor ./renderer/vendor
RUN mkdir -p /data /library && chown node:node /data /library
USER node
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "server/healthcheck.js"]
CMD ["node", "server/index.js"]
