# Pinned to the Bun version the tests run on. Change it deliberately.
ARG BUN_IMAGE=oven/bun:1.3.14-alpine

# Built web assets and bundled server JS are platform-independent, so everything
# builds natively even when targeting another architecture.
FROM --platform=$BUILDPLATFORM $BUN_IMAGE AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/cli/package.json apps/cli/
COPY apps/web/package.json apps/web/
COPY packages/auth/package.json packages/auth/
COPY packages/db/package.json packages/db/
COPY packages/events/package.json packages/events/
COPY packages/migrate/package.json packages/migrate/
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build:web
RUN bun build \
	apps/api/src/index.ts \
	apps/api/scripts/backup.ts \
	apps/api/scripts/restore.ts \
	apps/api/scripts/create-reset-link.ts \
	--outdir /app/dist/api \
	--root apps/api \
	--target=bun \
	--splitting \
	--minify
RUN printf '%s\n' \
	'{' \
	'  "type": "module",' \
	'  "scripts": {' \
	'    "start": "bun apps/api/src/index.js",' \
	'    "admin:reset-link": "bun apps/api/scripts/create-reset-link.js",' \
	'    "backup": "bun apps/api/scripts/backup.js",' \
	'    "restore": "bun apps/api/scripts/restore.js"' \
	'  }' \
	'}' > /app/dist/package.json

# Minimal rootfs for the target architecture: Bun, its 3 shared libs, TLS certs,
# and busybox (for the sh/cat/mkdir/tar restore commands documented in README.md).
FROM $BUN_IMAGE AS runtime
RUN mkdir -p /rootfs/bin /rootfs/lib /rootfs/usr/lib /rootfs/usr/local/bin \
		/rootfs/etc/ssl/certs /rootfs/tmp /rootfs/data /rootfs/app \
	&& cp -a /bin/busybox /rootfs/bin/busybox \
	&& ln -s busybox /rootfs/bin/sh \
	&& ln -s busybox /rootfs/bin/cat \
	&& ln -s busybox /rootfs/bin/mkdir \
	&& ln -s busybox /rootfs/bin/tar \
	&& cp -a /lib/ld-musl-*.so.1 /rootfs/lib/ \
	&& cp -a /usr/lib/libstdc++.so.6* /usr/lib/libgcc_s.so.1 /rootfs/usr/lib/ \
	&& cp -a /usr/local/bin/bun /rootfs/usr/local/bin/bun \
	&& cp -a /etc/ssl/certs/ca-certificates.crt /rootfs/etc/ssl/certs/ \
	&& grep -E '^(root|bun):' /etc/passwd > /rootfs/etc/passwd \
	&& grep -E '^(root|bun):' /etc/group > /rootfs/etc/group \
	&& chmod 1777 /rootfs/tmp \
	&& chown 1000:1000 /rootfs/data

FROM scratch AS release
WORKDIR /app
ENV PATH=/usr/local/bin:/bin
ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
ENV NODE_ENV=production
ENV PORT=3000
ENV DATABASE_PATH=/data/smelp.sqlite
COPY --from=runtime /rootfs /
COPY --from=build /app/dist/package.json ./
COPY migrations migrations
COPY --from=build /app/dist/api apps/api
COPY --from=build /app/apps/web/dist apps/web/dist
VOLUME /data
USER bun
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
	CMD ["bun", "-e", "fetch(`http://localhost:${process.env.PORT}/api/status`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["bun", "apps/api/src/index.js"]
