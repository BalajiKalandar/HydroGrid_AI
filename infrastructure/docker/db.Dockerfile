# HydroGrid database image: the pinned PostgreSQL 16 / PostGIS 3.7 Alpine image plus pgvector built from source.
# Alpine's own pgvector package targets Alpine's PostgreSQL, not this image's /usr/local build, so we compile.
# Version and source archive checksum are pinned; the build fails if the download does not match.
FROM postgis/postgis:16-3.7-alpine@sha256:e10a8947f11cfdb824336f026ff27eaedeae825de25d51b50cd16cef5b705a95

ARG PGVECTOR_VERSION=0.8.0
ARG PGVECTOR_SHA256=867a2c328d4928a5a9d6f052cd3bc78c7d60228a9b914ad32aa3db88e9de27b0

RUN set -eux; \
    apk add --no-cache --virtual .pgvector-build build-base; \
    wget -qO /tmp/pgvector.tar.gz "https://github.com/pgvector/pgvector/archive/refs/tags/v${PGVECTOR_VERSION}.tar.gz"; \
    echo "${PGVECTOR_SHA256}  /tmp/pgvector.tar.gz" | sha256sum -c -; \
    mkdir /tmp/pgvector; \
    tar -xzf /tmp/pgvector.tar.gz -C /tmp/pgvector --strip-components=1; \
    # with_llvm=no: no JIT bitcode (would need clang/llvm matching the server build); OPTFLAGS="": portable, no -march=native.
    make -C /tmp/pgvector with_llvm=no OPTFLAGS=""; \
    make -C /tmp/pgvector with_llvm=no OPTFLAGS="" install; \
    rm -rf /tmp/pgvector /tmp/pgvector.tar.gz; \
    apk del --no-network .pgvector-build; \
    test -f /usr/local/share/postgresql/extension/vector.control
