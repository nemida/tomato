CREATE TABLE IF NOT EXISTS payment_webhook_events (
  provider_event_id text PRIMARY KEY,
  event_type text NOT NULL,
  order_id uuid NOT NULL REFERENCES orders(id),
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_webhook_events_order_received_idx
  ON payment_webhook_events (order_id, received_at DESC);
