CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS rider_locations (
  rider_id text PRIMARY KEY,
  location geography(Point, 4326) NOT NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  capacity integer NOT NULL DEFAULT 1 CHECK (capacity > 0),
  last_ping_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rider_locations_geography_idx
  ON rider_locations USING GIST (location);
CREATE INDEX IF NOT EXISTS rider_locations_last_ping_idx
  ON rider_locations (last_ping_at DESC);
