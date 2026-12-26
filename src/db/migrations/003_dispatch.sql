ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS assigned_rider_id text;

ALTER TABLE rider_locations
  ADD COLUMN IF NOT EXISTS capacity integer NOT NULL DEFAULT 1 CHECK (capacity > 0);

CREATE TABLE IF NOT EXISTS restaurant_locations (
  restaurant_id text PRIMARY KEY,
  location geography(Point, 4326) NOT NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS restaurant_locations_geography_idx
  ON restaurant_locations USING GIST (location);

CREATE TABLE IF NOT EXISTS rider_offers (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rider_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED', 'DECLINED', 'SUPERSEDED')),
  offered_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  responded_at timestamptz,
  UNIQUE (order_id, rider_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS rider_offers_one_pending_per_order_idx
  ON rider_offers (order_id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS rider_offers_rider_pending_idx
  ON rider_offers (rider_id, expires_at) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS rider_offers_order_status_idx
  ON rider_offers (order_id, status);

CREATE TABLE IF NOT EXISTS dispatch_attempts (
  order_id uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  attempted_riders text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
