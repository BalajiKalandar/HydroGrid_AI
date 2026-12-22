-- 0005: B7 central-assistant conversations. A turn stores its question, resolved scope and the full validated answer.
-- Only scopes and intents of recent turns are sent back as context; prior answer text never re-enters a prompt.
CREATE TABLE assistant_conversations (
  conversation_id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE assistant_turns (
  conversation_id uuid NOT NULL REFERENCES assistant_conversations(conversation_id) ON DELETE CASCADE,
  turn_index integer NOT NULL CHECK (turn_index >= 0),
  question text NOT NULL,
  simulation_run_id uuid,
  intents text[] NOT NULL,
  scope jsonb NOT NULL,
  route text NOT NULL CHECK (route IN ('knowledge', 'run', 'combined', 'unanswerable')),
  generated_by text NOT NULL,
  llm_used boolean NOT NULL,
  answer jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, turn_index)
);
CREATE INDEX assistant_turns_run ON assistant_turns (simulation_run_id);
