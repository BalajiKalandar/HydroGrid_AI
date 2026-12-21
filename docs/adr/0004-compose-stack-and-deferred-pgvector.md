# ADR 0004: All services in Compose; defer pgvector

Date: 2026-12-21. Status: accepted by explicit user instruction.

## Decision

Run exactly three application services (web, api, intelligence) and three
infrastructure services (db, minio, mqtt) in Docker Compose. This supersedes
the host-application deployment choice in ADRs 0001 and 0003, without changing
service ownership, phase contracts or the closed-loop requirements.

Use the cached PostgreSQL 16 / PostGIS 3.7 Alpine image pinned by digest, in a
dedicated HydroGrid container and volume. Remove mandatory vector initialization
and the unused custom database Dockerfile. pgvector and vector-backed RAG are
deferred, not implemented. Add them through a tested image change and migration
later; do not rely on first-boot init scripts to upgrade an existing volume.

Host PostgreSQL port is 5440 because 5432 is occupied; GENGIS uses 5433. API
uses 3001 to avoid GENGIS's 3000. Inter-container connections use Compose service
names and internal ports. Host clients use loopback addresses. Credentials are
injected at runtime; .dockerignore excludes .env and generated/private local data.

## Consequences

`docker compose up -d --build` starts the development stack without host Node or
Python processes. The Node 22 images use pnpm 10.11.0 and the Python 3.11 image
uses uv 0.11.16 with lockfiles. These are development images, not production
deployment hardening. Vite serves the scaffold; no feature work is added.
MinIO remains pinned to the verified cached image. Database/storage volumes stay
separate from GENGIS. Do not remove volumes to rebuild application images.
