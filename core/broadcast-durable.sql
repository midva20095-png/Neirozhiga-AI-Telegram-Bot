CREATE TABLE IF NOT EXISTS broadcast_run (
    id UUID PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('running', 'stopped', 'abandoned', 'done')),
    request_id TEXT NOT NULL UNIQUE,
    confirm_hash TEXT NOT NULL,
    owner TEXT NOT NULL DEFAULT '',
    generation BIGINT NOT NULL DEFAULT 0,
    lease_expires_at TIMESTAMPTZ,
    legacy_offset INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS broadcast_run_one_active
    ON broadcast_run ((1))
    WHERE status IN ('running', 'stopped');

CREATE TABLE IF NOT EXISTS broadcast_recipient (
    run_id UUID NOT NULL REFERENCES broadcast_run(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    user_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('tg', 'vk')),
    community_id TEXT NOT NULL DEFAULT '',
    random_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('not_started', 'uncertain', 'confirmed', 'refused')),
    PRIMARY KEY (run_id, position)
);

CREATE TABLE IF NOT EXISTS broadcast_request (
    request_id TEXT PRIMARY KEY,
    confirm_hash TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('start', 'continue')),
    run_id UUID REFERENCES broadcast_run(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    used_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS broadcast_journal (
    id UUID PRIMARY KEY,
    run_id UUID NOT NULL REFERENCES broadcast_run(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('start', 'final')),
    body JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (run_id, kind)
);

CREATE OR REPLACE FUNCTION broadcast_recipient_frozen() RETURNS trigger AS $$
BEGIN
    IF NEW.user_id <> OLD.user_id
        OR NEW.platform <> OLD.platform
        OR NEW.community_id <> OLD.community_id
        OR NEW.random_id <> OLD.random_id
        OR NEW.position <> OLD.position
        OR NEW.run_id <> OLD.run_id THEN
        RAISE EXCEPTION 'recipient frozen';
    END IF;
    IF OLD.state IN ('uncertain', 'confirmed') AND NEW.state = 'not_started' THEN
        RAISE EXCEPTION 'delivery not retried';
    END IF;
    IF OLD.state = 'confirmed' AND NEW.state <> 'confirmed' THEN
        RAISE EXCEPTION 'delivery not retried';
    END IF;
    IF OLD.state = 'refused' AND NEW.state <> 'refused' THEN
        RAISE EXCEPTION 'delivery not retried';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS broadcast_recipient_frozen_trg ON broadcast_recipient;
CREATE TRIGGER broadcast_recipient_frozen_trg
    BEFORE UPDATE ON broadcast_recipient
    FOR EACH ROW
    EXECUTE FUNCTION broadcast_recipient_frozen();
