# ADR 0003: Reproducible local setup without feature expansion

Date: 2026-12-21. Status: accepted for local development; infrastructure incomplete.

Superseded in part by ADR 0004: the full Docker stack is now running with
PostgreSQL/PostGIS. pgvector is explicitly deferred. The prior host commands and
database build below describe setup history; use HANDOVER.md for current commands.

## Decision

Use Node 22, repository-pinned pnpm 10.11.0 and uv-managed Python 3.11. Record
dependency resolution in pnpm-lock.yaml and services/intelligence/uv.lock. Install
the Python base and dev dependencies only; engineering and AI extras remain
optional. Keep credentials in ignored root .env and generated data under ignored
data/generated. Vite reads root .env; only VITE_ variables are browser-visible.
Never put secrets in VITE_ variables.

Retain the pinned database/PostGIS base. The database Dockerfile
uses HTTPS and the PostgreSQL Bullseye package archive because the original URLs
failed. MINIO_IMAGE allows a trusted pinned image override without changing the
storage architecture. Following user approval, MinIO now uses the cached
RELEASE.2025-09-07T16-13-09Z image pinned by immutable digest; its health and
authenticated S3 access were verified with a dedicated HydroGrid volume.
No unverified image replacement or TLS bypass is adopted.

## Consequences

The default system pnpm/Python versions need not be changed. On this machine use
`npm exec --yes --package=pnpm@10.11.0 -- pnpm <command>` and `uv run --project
services/intelligence ...`. Docker trust/registry blockers remain explicit in
[KNOWN_ISSUES](../KNOWN_ISSUES.md). A passing scaffold health check is not an
infrastructure readiness check or proof of closed-loop implementation.
