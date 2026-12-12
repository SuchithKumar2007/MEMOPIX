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

# Ephemeral cloud hosts (Koyeb/Render) require Google Drive BYOS for every user
ENV NODE_ENV=production
ENV PORT=8000
ENV REQUIRE_BYOS_FOR_ALL=true

EXPOSE 8000

CMD ["node", "dist/server.js"]
