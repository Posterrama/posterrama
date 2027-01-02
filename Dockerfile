# Posterrama in a container. Everything of the user lives in /data; see docker-compose.example.yml.
FROM node:24-bookworm-slim AS packages
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
# The image has the ffmpeg of Debian, see below. Naming a program here saves the download of another
RUN FFMPEG_BIN=/bin/true npm ci --omit=dev

FROM node:24-bookworm-slim
# ffmpeg is for motion posters. With --build-arg WITH_BROWSER=true it also has a browser, which makes the
# Living Posters of Front Row; without that the image stays small
ARG WITH_BROWSER=
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ${WITH_BROWSER:+chromium} \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    SERVER_PORT=4000 \
    POSTERRAMA_DATA_DIR=/data \
    POSTERRAMA_IN_CONTAINER=true

WORKDIR /app
COPY --from=packages /app/node_modules ./node_modules
COPY . .

# The code belongs to root, so the server can only write in /data
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data

# 4001 is the public page, which has its own switch on the admin page
EXPOSE 4000 4001

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.SERVER_PORT + '/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "server.js"]
