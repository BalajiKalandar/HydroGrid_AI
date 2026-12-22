-- 0008: operator acknowledgement of detector alarms. Human record only: it never changes the detector output,
-- the simulation or any equipment (no actuation). One acknowledgement per alarm.
CREATE TABLE alarm_acknowledgements (
  anomaly_id uuid PRIMARY KEY REFERENCES anomalies (anomaly_id) ON DELETE CASCADE,
  acknowledged_by text NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  acknowledged_at timestamptz NOT NULL DEFAULT now()
);
