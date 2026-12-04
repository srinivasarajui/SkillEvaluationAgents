-- WP E (staff assistants): agent_runs needs who ran the assistant, in which mode, which tools it called and
-- what came of it. Additive only.
ALTER TABLE agent_runs ADD COLUMN user_id TEXT;
ALTER TABLE agent_runs ADD COLUMN mode TEXT;
ALTER TABLE agent_runs ADD COLUMN tool_calls_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agent_runs ADD COLUMN result_json TEXT;
CREATE INDEX idx_agent_runs_user ON agent_runs(user_id, created_at) WHERE user_id IS NOT NULL;
