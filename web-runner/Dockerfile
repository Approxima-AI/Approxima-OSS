# Base: official Playwright image — includes Chromium + all system deps
FROM mcr.microsoft.com/playwright:v1.59.0-noble

WORKDIR /app

# 1. Install deps (cached unless package.json changes)
COPY web-runner/package.json ./
RUN npm install --production=false

# 2. Copy source and shared module
COPY shared/ ../shared/
COPY web-runner/src/ ./src/

# 3. Prune dev deps for smaller image
RUN npm prune --production

CMD ["npx", "tsx", "src/index.ts"]
