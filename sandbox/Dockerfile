# Sandbox image: one container per session runs the agent runner.
# Build from the repo root:  docker build -f sandbox/Dockerfile -t software-factory-sandbox:latest .

# ---- build: install only the runner's runtime dependencies, for this platform only ----
FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /src
COPY . .
# The workspace installs macOS binaries too (for developers' node_modules); the image doesn't need them.
RUN sed -i '/^supportedArchitectures:/,/^$/d' pnpm-workspace.yaml \
 && pnpm --filter @sf/runner deploy --prod /opt/sf

# ---- runtime ----
FROM node:22-bookworm-slim

# Tools the agent uses to build and check documents, data and media.
RUN apt-get update && apt-get install -y --no-install-recommends \
      bash ca-certificates curl git \
      python3 python3-pip python3-venv \
      libreoffice-core libreoffice-writer libreoffice-calc libreoffice-impress \
      pandoc poppler-utils qpdf ffmpeg fonts-dejavu fonts-liberation \
    && rm -rf /var/lib/apt/lists/*
RUN pip3 install --break-system-packages --no-cache-dir \
      pandas numpy matplotlib openpyxl python-docx python-pptx pypdf pdfplumber reportlab
RUN npm install -g --omit=dev docx pptxgenjs && npm cache clean --force
# Playwright and Chromium arrive with the browser tool (Stage 13).

COPY --from=build /opt/sf /opt/sf

# The base image's "node" user has uid 1000; rename it to "agent".
RUN usermod -l agent -d /home/agent -m node && groupmod -n agent node \
 && mkdir -p /workspace && chown agent:agent /workspace

USER agent
WORKDIR /workspace
ENV SF_WORKSPACE=/workspace \
    PYTHONDONTWRITEBYTECODE=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
# Load tsx by absolute path: the working directory is the user's workspace, not /opt/sf.
ENTRYPOINT ["node", "--import", "/opt/sf/node_modules/tsx/dist/loader.mjs", "/opt/sf/src/main.ts"]
