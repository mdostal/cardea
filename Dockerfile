# Cardea: the standalone service in a container (R0.10, D24).
#
# Each release is published from this file for amd64 and arm64 by scripts/container-release.mjs
# (README, "Container"); `compose.yaml` runs the published image. Build and run it yourself:
#   docker build -t cardea:dev .
#   docker volume create cardea-data
#   docker run --rm -v cardea-data:/data cardea:dev init --yes --receptionist studio --brand "Example Studio" --blurb "Design consulting." --no-record-audio
#   docker run -d --name cardea --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -v cardea-data:/data cardea:dev
#
# No port is published by default and this file has no EXPOSE. If a port must be published, publish
# it to the host's loopback only: -p 127.0.0.1:8752:8752.
#
# Base image: node:24-slim pinned by its multi-arch index digest (amd64 and arm64 share it), in both
# stages. Refreshed by hand: run `docker buildx imagetools inspect node:24-slim` and copy the top-level
# "Digest:" line (the index, not a per-platform manifest). The digest below was read on 2026-12-12 from
# the registry's `Docker-Content-Digest` header for node:24-slim (OCI image index; Node 24.24.0).
#
# One container per volume. The service's bind guard refuses a second `cardea start` on the same
# home only within one network namespace; two containers on the same volume each have their own and
# both would start. That is an accepted risk: run `init` as a separate `docker run --rm` against the
# volume, then one long-running container per volume.
#
# What the next epic will hit (none of it is built here):
# - Local STT, TTS and LLM models need their weights on the /data volume and a writable cache
#   directory that is not the read-only root: a cache path under /data, set by environment.
# - Audio buffers need a tmpfs sized for them, so the documented `--tmpfs /tmp` gains a size option
#   (for example `--tmpfs /tmp:size=256m`).
# - Calls to phone, voice and model providers need egress; the no-published-port rule does not
#   restrict egress.
# - Provider webhooks need a published port bound to loopback behind a reverse proxy or a tunnel; that
#   is a deployment choice for the hosting guide.
# - The Pipecat voice runtime (D31) is a Python sidecar: the runtime stage will gain a second language
#   runtime and a supervised second process. Expect a process supervisor and a larger image then.
#   Nothing here assumes the service is the only process or that it runs as PID 1.
# The read-only root, the numeric user and the dropped capabilities stay through all of that.

FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS build
WORKDIR /app

# Every workspace manifest and the lockfile, so `npm ci` sees the lockfile in sync. No install script
# runs (--ignore-scripts); nothing the build needs has one.
COPY package.json package-lock.json ./
COPY packages/conversation/package.json packages/conversation/
COPY apps/receptionist/package.json apps/receptionist/
COPY apps/operator-ui/package.json apps/operator-ui/
RUN npm ci --ignore-scripts

COPY tsconfig.base.json ./
COPY scripts/copy-assets.mjs scripts/
# The personal-data scan's rule table, which the build copies beside the lesson checker (scripts/copy-assets.mjs).
COPY scripts/scan-rules.mjs scripts/scrub-host-paths.mjs scripts/
COPY packages/conversation/tsconfig.json packages/conversation/
COPY packages/conversation/src packages/conversation/src
COPY apps/receptionist/tsconfig.json apps/receptionist/
COPY apps/receptionist/src apps/receptionist/src
# The guides for AI agents, which the build copies into the application (scripts/copy-assets.mjs).
COPY AGENTS.md llms.txt ./
COPY skills skills
# The engine and the application.
RUN npm run build --workspace @cardea/conversation --workspace @cardea/receptionist
# The operator page the operator listener serves under /ui/ (PANT-5039). Only its `vite build`: the
# token step reads the brand files under .pHive, which never enter the build context, and its output
# (src/styles/tokens.css) is checked in. The page imports a few files of apps/receptionist/src, copied above.
COPY apps/operator-ui/tsconfig.json apps/operator-ui/vite.config.ts apps/operator-ui/index.html apps/operator-ui/panel.html apps/operator-ui/
COPY apps/operator-ui/public apps/operator-ui/public
COPY apps/operator-ui/src apps/operator-ui/src
WORKDIR /app/apps/operator-ui
RUN ../../node_modules/.bin/vite build

FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime

# Place for a second language runtime (the Python voice sidecar, next epic) and its supervisor.

WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/conversation/package.json packages/conversation/
COPY apps/receptionist/package.json apps/receptionist/
COPY apps/operator-ui/package.json apps/operator-ui/
COPY --from=build /app/packages/conversation/dist packages/conversation/dist
COPY --from=build /app/apps/receptionist/dist apps/receptionist/dist
COPY --from=build /app/apps/operator-ui/dist apps/operator-ui/dist
# The list that names the two installers of this release by SHA-256 (where/release-files.ts reads it).
COPY release-files.sha256 ./
# Production dependencies of the application only; the engine is installed as a workspace package
# and `cardea` is linked into node_modules/.bin.
RUN npm ci --omit=dev --ignore-scripts --workspace @cardea/receptionist \
  && npm cache clean --force \
  && mkdir -p /data \
  && chown 10001:10001 /data \
  && chmod 0700 /data

# CARDEA_HOST=0.0.0.0 inside the container's own network namespace only; the code default stays
# 127.0.0.1, and nothing is published unless the operator publishes it (loopback only).
ENV NODE_ENV=production \
  CARDEA_HOME=/data \
  CARDEA_HOST=0.0.0.0 \
  CARDEA_IN_CONTAINER=1 \
  TMPDIR=/tmp \
  PATH=/app/node_modules/.bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# /data is created and owned by the service user above, so a named volume used for the first time
# inherits that owner. A bind mount does not: chown it to 10001 on the host first.
VOLUME ["/data"]
USER 10001:10001

# The container's own node answers the health check; no curl or wget is installed.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.CARDEA_PORT || '8752') + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["cardea"]
CMD ["start"]
