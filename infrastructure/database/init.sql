CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS assets (id text PRIMARY KEY, kind text NOT NULL, name text NOT NULL, geom geometry(Geometry,4326), provenance text NOT NULL CHECK (provenance IN ('synthetic','real','hybrid')));
