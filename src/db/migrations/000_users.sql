CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);
