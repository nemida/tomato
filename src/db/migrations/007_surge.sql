ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS surge_multiplier numeric(6,3) NOT NULL DEFAULT 1.0 CHECK (surge_multiplier >= 1.0);

CREATE TABLE IF NOT EXISTS dispatch_surge_zones (
  id bigserial PRIMARY KEY,
  zone_name text NOT NULL,
  center geography(Point, 4326) NOT NULL,
  radius_meters integer NOT NULL CHECK (radius_meters > 0),
  multiplier numeric(6,3) NOT NULL CHECK (multiplier >= 1.0),
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  enabled boolean NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS dispatch_surge_zones_center_idx
  ON dispatch_surge_zones USING GIST (center);
CREATE INDEX IF NOT EXISTS dispatch_surge_zones_active_idx
  ON dispatch_surge_zones (enabled, starts_at, ends_at);
