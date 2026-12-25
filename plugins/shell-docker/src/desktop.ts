export const dockerfile = `ARG BASE_IMAGE=ghcr.io/astral-sh/uv:debian
ARG AGENT_BROWSER_VERSION=0.42.0
ARG CUA_DRIVER_VERSION=0.52.0

FROM node:24-bookworm-slim AS agent-browser

ARG AGENT_BROWSER_VERSION

RUN npm install -g agent-browser@\${AGENT_BROWSER_VERSION} && npm cache clean --force

FROM \${BASE_IMAGE}

ARG CUA_DRIVER_VERSION

ENV DEBIAN_FRONTEND=noninteractive
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium
ENV AGENT_BROWSER_ARGS=--force-renderer-accessibility

RUN apt-get update && apt-get install -y --no-install-recommends \\
    tigervnc-standalone-server \\
    openbox \\
    x11-utils \\
    x11-xserver-utils \\
    xauth \\
    dbus \\
    dbus-x11 \\
    at-spi2-core \\
    fonts-dejavu-core \\
    chromium \\
    ca-certificates \\
    curl \\
    procps \\
  && rm -rf /var/lib/apt/lists/*

COPY --from=agent-browser /usr/local/lib/node_modules/agent-browser /opt/agent-browser
RUN ln -s /opt/agent-browser/bin/agent-browser-linux-x64 /usr/local/bin/agent-browser

RUN curl -fsSL -o /tmp/cua.tar.gz \\
      https://github.com/trycua/cua/releases/download/cua-driver-rs-v\${CUA_DRIVER_VERSION}/cua-driver-rs-\${CUA_DRIVER_VERSION}-linux-x86_64-binary.tar.gz \\
  && mkdir -p /opt/cua \\
  && tar -xzf /tmp/cua.tar.gz -C /opt/cua \\
  && rm /tmp/cua.tar.gz \\
  && ln -s /opt/cua/cua-driver /usr/local/bin/cua-driver

COPY desktop-start /usr/local/bin/desktop-start
RUN chmod +x /usr/local/bin/desktop-start
`

export const desktopStart = `#!/bin/bash
set -eu

if pgrep -x Xvnc >/dev/null; then
  exit 0
fi

dbus-daemon --session --address=unix:path=/tmp/dbus-session --fork
export DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session
export DISPLAY=:1

nohup /usr/libexec/at-spi-bus-launcher >/tmp/at-spi.log 2>&1 &
for _ in $(seq 1 50); do
  if dbus-send --session --dest=org.a11y.Bus --print-reply /org/a11y/bus org.freedesktop.DBus.Properties.Get string:org.a11y.Status string:IsEnabled >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done

rm -f /tmp/.X1-lock /tmp/.X11-unix/X1
nohup Xvnc :1 -geometry 1280x800 -depth 24 -SecurityTypes None -rfbport 5901 \\
  >/tmp/xvnc.log 2>&1 &
nohup openbox >/tmp/openbox.log 2>&1 &

for _ in $(seq 1 50); do
  if xdpyinfo -display :1 >/dev/null 2>&1; then
    exit 0
  fi
  sleep 0.1
done
tail -n 5 /tmp/xvnc.log >&2
exit 1
`
