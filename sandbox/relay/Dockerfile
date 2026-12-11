# Model relay: the only path from sandboxes to the model API. Holds the real API key.
# Build from the repo root:  docker build -f sandbox/relay/Dockerfile -t software-factory-relay:latest .
FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /src
COPY . .
RUN sed -i '/^supportedArchitectures:/,/^$/d' pnpm-workspace.yaml \
 && pnpm install --frozen-lockfile --filter @sf/server... \
 && pnpm --filter @sf/server exec esbuild src/relay/main.ts --bundle --platform=node --target=node22 --format=esm --outfile=/out/relay.mjs

FROM node:22-bookworm-slim
COPY --from=build /out/relay.mjs /opt/relay/relay.mjs
USER node
EXPOSE 8790
HEALTHCHECK --interval=10s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8790/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "/opt/relay/relay.mjs"]
