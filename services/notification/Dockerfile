# Image of the notification service. Build it from the repository root:
#   docker build -f services/notification/Dockerfile -t notification-service .
# Workspace packages ship as TypeScript source and run under Node's type stripping, which works only
# outside node_modules. So the image keeps the workspace layout and pnpm's symlinks: packages stay in
# /app/packages and are linked into node_modules (docs/adr/0006, docs/adr/0007).

FROM node:26.15.0-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS tools
ENV TURBO_TELEMETRY_DISABLED=1
# Build tools only, at exact versions (the repository's own); not in the final image. They are not
# checked against the lockfile's integrity hashes yet (docs/adr/0007, not done yet).
RUN npm install --global --ignore-scripts pnpm@12.29.0 turbo@2.11.14

# Only the service and the workspace packages it depends on, with a matching pruned lockfile.
FROM tools AS prune
WORKDIR /repo
COPY . .
RUN turbo prune @workspace/notification-service --docker --out-dir /out

# Production dependencies first (cached while manifests are unchanged), then the source.
FROM tools AS install
WORKDIR /app
COPY --from=prune /out/json/ .
RUN pnpm install --frozen-lockfile --prod
COPY --from=prune /out/full/ .
# The pruned workspace also holds development-only packages (TypeScript and ESLint configuration,
# test helpers); nothing at run time imports them.
RUN rm -rf tooling packages/testing

FROM node:26.15.0-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e
ENV NODE_ENV=production
# The service never installs anything: package managers are only attack surface and scanner noise.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
# Owned by root and read-only for the unprivileged user that runs the service.
COPY --from=install /app /app
USER node
WORKDIR /app/services/notification
EXPOSE 3000
# The migration step uses the same image: docker run ... node src/migrate.ts
CMD ["node", "--import", "@workspace/telemetry/register", "src/main.ts"]
