-- 0006: local API users. Passwords are stored only as scrypt hashes (salt$hash, hex); roles are viewer or operator.
CREATE TABLE api_users (
  username text PRIMARY KEY CHECK (username ~ '^[a-z0-9_.-]{3,32}$'),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('viewer', 'operator')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

-- Uploaded files: bytes in a private object bucket, metadata here. Content is user-supplied and unverified.
CREATE TABLE uploads (
  upload_id uuid PRIMARY KEY,
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  kind text NOT NULL CHECK (kind IN ('csv', 'json', 'geojson', 'pdf', 'png', 'jpeg')),
  content_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  object_key text NOT NULL UNIQUE,
  summary jsonb NOT NULL,
  provenance text NOT NULL DEFAULT 'uploaded_unverified' CHECK (provenance = 'uploaded_unverified'),
  uploaded_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX uploads_created ON uploads (created_at DESC);
