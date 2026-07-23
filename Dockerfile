FROM node:20-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    python3-venv \
    ffmpeg \
    curl \
    ca-certificates \
    && pip3 install --no-cache-dir --break-system-packages \
      "yt-dlp[default,curl-cffi]" \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .

ENV NODE_PATH=/usr/local/bin/node
EXPOSE 3000

# Keep yt-dlp fresh on every boot (extractors change often)
CMD ["sh", "-c", "pip3 install -U --break-system-packages 'yt-dlp[default,curl-cffi]' && node server.js"]
