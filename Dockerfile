FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install backend dependencies
COPY backend/package*.json ./
RUN npm ci --no-audit --no-fund

# Generate Prisma Client for Linux runtime
COPY backend/prisma ./prisma
RUN npx prisma generate

# Build TypeScript backend
COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN npm run build

# Ensure /tmp/memopix_storage is writable even under non-root UID 1000 (Hugging Face Spaces)
RUN mkdir -p /tmp/memopix_storage && chmod 777 /tmp/memopix_storage

ENV NODE_ENV=production
ENV PORT=7860
ENV LOCAL_STORAGE_PATH=/tmp/memopix_storage
ENV REQUIRE_BYOS_FOR_ALL=true

EXPOSE 7860

CMD ["node", "dist/server.js"]
