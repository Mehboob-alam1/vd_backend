FROM node:18-slim

RUN apt-get update && apt-get install -y \
    python3 \
    python3-pip \
    ffmpeg \
    curl \
    && pip3 install yt-dlp --break-system-packages \
    && apt-get clean

WORKDIR /app

COPY package*.json ./
RUN npm install

COPY . .

EXPOSE 3000

CMD ["node", "server.js"]
```

6. **Ctrl+S** se save karo

---

Aapka folder ab aisa dikhna chahiye:
```
📁 node_modules
📄 Dockerfile        ← NAYA
📄 server.js
📄 package.json
📄 package-lock.json