# syntax=docker/dockerfile:1.7
FROM node:24-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc turbo.json tsconfig*.json ./
COPY apps ./apps
COPY packages ./packages
RUN pnpm install --frozen-lockfile
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ARG API_INTERNAL_URL=http://api:4000
ARG GIT_COMMIT_SHA
ARG LEGAL_CONTACT_EMAIL
ARG LEGAL_ENTITY_NAME
ARG LEGAL_ENTITY_ADDRESS
ARG LEGAL_GOVERNING_LAW
ARG LEGAL_VENUE
ARG LEGAL_HOSTING_REGION
ARG LEGAL_REPOSITORY_URL
ARG LEGAL_BILLING_ENABLED
ARG LEGAL_INTERNATIONAL_TRANSFERS
ARG LEGAL_DATABASE_PROVIDER
ARG LEGAL_ADDITIONAL_SUBPROCESSORS
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL API_INTERNAL_URL=$API_INTERNAL_URL GIT_COMMIT_SHA=$GIT_COMMIT_SHA NEXT_TELEMETRY_DISABLED=1
RUN pnpm turbo run build --filter=@steward/web...

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
