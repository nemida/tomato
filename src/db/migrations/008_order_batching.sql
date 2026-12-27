CREATE TABLE IF NOT EXISTS delivery_routes (
  id uuid PRIMARY KEY,
  rider_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'COMPLETED', 'CANCELLED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS route_id uuid REFERENCES delivery_routes(id);
CREATE INDEX IF NOT EXISTS orders_route_status_idx ON orders (route_id, status) WHERE route_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_assigned_rider_active_idx ON orders (assigned_rider_id, status) WHERE assigned_rider_id IS NOT NULL;
