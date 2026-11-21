FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/providers/package.json ./packages/providers/package.json
COPY packages/mcp-server/package.json ./packages/mcp-server/package.json
COPY packages/workflows/package.json ./packages/workflows/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/web ./apps/web
RUN npm ci --workspace=@actionbridge/web --include-workspace-root
ARG API_INTERNAL_URL=http://api:4000
ENV API_INTERNAL_URL=${API_INTERNAL_URL}
RUN npm run build --workspace=@actionbridge/web

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/web ./apps/web
EXPOSE 3000
CMD ["npx", "--workspace=@actionbridge/web", "next", "start", "-p", "3000", "-H", "0.0.0.0"]
