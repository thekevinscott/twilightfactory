FROM node:24-trixie-slim
# libfaketime lets a spec speed up the clock of the tf it starts, through LD_PRELOAD, instead of waiting real seconds (#3656).
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates fd-find g++ gh git just libfaketime make python3 ripgrep \
  && ln -s /usr/bin/fdfind /usr/local/bin/fd \
  && rm -rf /var/lib/apt/lists/*
ENV PNPM_HOME=/opt/pnpm
ENV COREPACK_HOME=/opt/corepack
ENV PATH=$PNPM_HOME/bin:$PNPM_HOME:$PATH
ENV HOME=/tmp/home
RUN corepack enable \
  && corepack install --global pnpm@12.16.1 \
  && mkdir -p /tmp/warm && cd /tmp/warm && echo '{"scripts":{"warm":"true"}}' > package.json && pnpm run warm \
  && rm -rf /tmp/warm \
  && chmod -R a+rX /opt/corepack
# tf's own commits and rebases, as in DELIVER and the review site's mark, need an identity, as they have on a real machine.
RUN git config --system user.name tf && git config --system user.email tf@example.com
# corepack made Node's default compile cache as root above; specs run as the host user.
RUN chmod -R a+rwX /tmp/node-compile-cache
# The review site's browser specs (#1513). Keep the version equal to playwright-core in the root package.json:
# each release drives only its own browser build.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN HOME=/root pnpm dlx playwright-core@1.65.2 install --with-deps --only-shell chromium \
  && rm -rf /var/lib/apt/lists/* /root/.cache /root/.local \
  && chmod -R a+rX /opt/ms-playwright
