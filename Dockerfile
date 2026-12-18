FROM node:24-bookworm-slim

# yt-dlp and ffmpeg are installed in the image, not in the application.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates ffmpeg python3 python3-pip \
  && python3 -m pip install --no-cache-dir --break-system-packages --upgrade 'yt-dlp[default]' \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json index.js ./
COPY public ./public

RUN mkdir -p /data && chown -R node:node /data /app

USER node

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "index.js"]
