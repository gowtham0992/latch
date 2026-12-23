# OpenClaw inside an OpenShell sandbox. Node is checked against the checksums nodejs.org publishes.
#   docker build -t openclaw-inside examples/openclaw-inside
FROM nvcr.io/nvidia/base/ubuntu:24.04
USER root
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates python3 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -u 10001 -s /bin/bash sandbox && mkdir -p /sandbox && chown sandbox:sandbox /sandbox
ARG NODE=v24.24.0
RUN set -e; case "$(uname -m)" in \
      aarch64) A=arm64 S=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8;; \
      x86_64) A=x64 S=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937;; esac; \
    curl -fsSLo /tmp/node.tar.gz "https://nodejs.org/dist/$NODE/node-$NODE-linux-$A.tar.gz"; echo "$S  /tmp/node.tar.gz" | sha256sum -c -; \
    mkdir /opt/node; tar -xzf /tmp/node.tar.gz -C /opt/node --strip-components=1; \
    for b in node npm npx; do ln -s /opt/node/bin/$b /usr/local/bin/$b; done
# The last line of this step matters: a cache left by root would stay in every sandbox made from the image.
RUN npm install -g --prefix /usr/local --no-audit --no-fund openclaw@2026.12.13 && openclaw --version \
 && rm -rf /tmp/* /root/.npm /root/.cache
WORKDIR /sandbox
