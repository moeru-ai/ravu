export const shellDockerfile = `ARG BASE_IMAGE=ghcr.io/astral-sh/uv:debian
ARG NODE_IMAGE=node:24-trixie-slim

FROM \${NODE_IMAGE} AS node

FROM \${BASE_IMAGE}

ARG ACPX_VERSION=0.21.1
ARG FWT_VERSION=0.0.6

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \\
  && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \\
  && npm install -g acpx@\${ACPX_VERSION} @moeru-ai/fwt@\${FWT_VERSION} \\
  && npm cache clean --force
RUN apt-get update && apt-get install -y --no-install-recommends libfaketime \\
  && ln -s "$(dpkg -L libfaketime | grep 'libfaketime.so.1$')" /usr/local/lib/libfaketime.so.1 \\
  && rm -rf /var/lib/apt/lists/*
`
