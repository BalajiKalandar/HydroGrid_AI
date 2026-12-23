FROM node:22-bookworm-slim AS base
WORKDIR /workspace
RUN npm install --global pnpm@10.11.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN pnpm install --frozen-lockfile
COPY apps ./apps
COPY packages ./packages
COPY data/synthetic ./data/synthetic
COPY data/hydroflow-reference ./data/hydroflow-reference
RUN pnpm build

FROM base AS api
WORKDIR /workspace/apps/api
ENV API_HOST=0.0.0.0 API_PORT=3001
CMD ["pnpm", "exec", "tsx", "src/index.ts"]

FROM base AS web
WORKDIR /workspace/apps/web
CMD ["pnpm", "exec", "vite", "--host", "0.0.0.0"]
