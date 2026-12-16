# Browser egress proxy: the only way sandbox browsers reach the web (public addresses only, per-session
# credentials, visits logged). Shell tools in the sandbox use the stricter egress proxy instead.
# Build from the repo root:  docker build -f sandbox/browser-proxy/Dockerfile -t software-factory-browser-proxy:latest .
FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /src
COPY . .
RUN sed -i '/^supportedArchitectures:/,/^$/d' pnpm-workspace.yaml \
 && pnpm install --frozen-lockfile --filter @sf/server... \
 && pnpm --filter @sf/server exec esbuild src/relay/browserProxyMain.ts --bundle --platform=node --target=node22 --format=esm --outfile=/out/browser-proxy.mjs


FROM node:22-bookworm-slim
COPY --from=build /out/browser-proxy.mjs /opt/browser-proxy/browser-proxy.mjs
USER node
EXPOSE 3129
CMD ["node", "/opt/browser-proxy/browser-proxy.mjs"]
