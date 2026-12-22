-- 0009: append-only audit of state-changing API requests (who, what, when, outcome). No request bodies, passwords or
-- tokens are stored; only method, route path, status and the signed-in user.
CREATE TABLE audit_events (
  audit_id bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  username text,
  role text,
  method text NOT NULL,
  path text NOT NULL CHECK (length(path) <= 300),
  status integer NOT NULL,
  duration_ms integer NOT NULL
);
CREATE INDEX audit_events_time ON audit_events (occurred_at DESC);
