CREATE TABLE IF NOT EXISTS restaurant_locations (
  restaurant_id text PRIMARY KEY,
  location geography(Point, 4326) NOT NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS restaurant_locations_geography_idx
  ON restaurant_locations USING GIST (location);
