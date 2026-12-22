# syntax=docker/dockerfile:1

# ==============================================================================
# Stage 1: Clean Source Web Build (builds @proj-airi/stage-web straight from git)
# ==============================================================================
FROM node:24-bookworm-slim AS web-builder

WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git python3 build-essential \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable

ENV pnpm_config_store_dir=/root/.pnpm-store

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches/ ./patches/
RUN --mount=type=cache,id=pnpm-store,target=/root/.pnpm-store \
    pnpm fetch

COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.pnpm-store \
    pnpm install --frozen-lockfile --offline && \
    pnpm -F @proj-airi/stage-web run build

# Optional compliance strip: remove build-time Live2D proprietary Core so runtime
# `/data/runtime-assets/` self-bootstrap downloads it on user consent/command.
ARG STRIP_LIVE2D_CORE=1
RUN if [ "$STRIP_LIVE2D_CORE" = "1" ]; then \
      rm -rf /src/apps/stage-web/dist/assets/js/CubismSdkForWeb-*; \
    fi

# ==============================================================================
# Stage 2: Minimal Headless Runtime Image (amd64 / arm64)
# ==============================================================================
FROM node:22-bookworm-slim AS runtime

WORKDIR /app/apps/headless-server
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY apps/headless-server/package.json ./package.json
ARG INSTALL_OPENCODE_SDK=1
RUN if [ "$INSTALL_OPENCODE_SDK" = "1" ]; then \
      npm install --omit=dev --ignore-scripts --no-audit --no-fund @opencode/sdk@^2.3.2 || true; \
    fi

COPY apps/headless-server/ ./
COPY --from=web-builder /src/apps/stage-web/dist /app/apps/headless-server/public

ENV NODE_ENV=production \
    AIRI_HOST=0.0.0.0 \
    AIRI_PORT=18800 \
    AIRI_DATA_DIR=/data \
    AIRI_WEB_DIR=/app/apps/headless-server/public

VOLUME ["/data"]
EXPOSE 18800

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.AIRI_PORT || 18800) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.mjs"]
