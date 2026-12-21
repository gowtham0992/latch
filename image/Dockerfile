FROM nvcr.io/nvidia/base/ubuntu:24.04
USER root
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates python3 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -u 10001 -s /bin/bash sandbox && mkdir -p /sandbox /agent && chown sandbox:sandbox /sandbox /agent
WORKDIR /sandbox
