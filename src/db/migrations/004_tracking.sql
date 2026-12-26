CREATE TABLE IF NOT EXISTS order_tracking_events (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('STATUS', 'LOCATION', 'ETA')),
  status text,
  latitude double precision,
  longitude double precision,
  eta_minutes integer CHECK (eta_minutes IS NULL OR eta_minutes >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS order_tracking_events_order_created_idx
  ON order_tracking_events (order_id, created_at DESC);

CREATE OR REPLACE FUNCTION notify_order_tracking_event() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('order_tracking_events', NEW.order_id::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS order_tracking_events_notify ON order_tracking_events;
CREATE TRIGGER order_tracking_events_notify
AFTER INSERT ON order_tracking_events
FOR EACH ROW EXECUTE FUNCTION notify_order_tracking_event();
