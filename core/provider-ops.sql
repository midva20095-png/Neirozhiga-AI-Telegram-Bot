CREATE TABLE IF NOT EXISTS provider_generation (
    id UUID PRIMARY KEY,
    charge_id UUID REFERENCES gen_charge(id),
    paid BOOLEAN NOT NULL,
    owner_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('tg', 'vk')),
    community_id TEXT NOT NULL DEFAULT '',
    model_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT provider_generation_paid_charge CHECK (paid = false OR charge_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS provider_attempt (
    id UUID PRIMARY KEY,
    generation_id UUID NOT NULL REFERENCES provider_generation(id),
    provider TEXT NOT NULL,
    account_key TEXT NOT NULL,
    prep_state TEXT NOT NULL CHECK (prep_state IN ('preparing', 'ready', 'abandoned')),
    provider_status TEXT NOT NULL CHECK (provider_status IN ('none', 'unknown', 'accepted', 'failed', 'completed')),
    external_id TEXT,
    cost_amount NUMERIC(12, 4),
    cost_currency TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT provider_attempt_external_when_known CHECK (
        provider_status NOT IN ('accepted', 'completed') OR external_id IS NOT NULL
    ),
    CONSTRAINT provider_attempt_cost_pair CHECK (
        (cost_amount IS NULL AND cost_currency IS NULL)
        OR (cost_amount IS NOT NULL AND cost_currency IS NOT NULL AND cost_amount >= 0)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS provider_attempt_external_uidx
    ON provider_attempt (provider, account_key, external_id)
    WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS provider_result (
    id UUID PRIMARY KEY,
    attempt_id UUID NOT NULL REFERENCES provider_attempt(id),
    composition_index INTEGER NOT NULL CHECK (composition_index >= 0),
    work_id BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (attempt_id, composition_index)
);

CREATE TABLE IF NOT EXISTS provider_recovery_lease (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    owner TEXT NOT NULL DEFAULT '',
    generation BIGINT NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ
);

INSERT INTO provider_recovery_lease (id, owner, generation)
VALUES (1, '', 0)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION provider_attempt_transition() RETURNS trigger AS $$
BEGIN
    IF OLD.prep_state = 'abandoned' AND NEW.prep_state <> 'abandoned' THEN
        RAISE EXCEPTION 'prep closed';
    END IF;
    IF OLD.prep_state = 'ready' AND NEW.prep_state = 'preparing' THEN
        RAISE EXCEPTION 'prep back';
    END IF;
    IF OLD.provider_status = 'none' AND NEW.provider_status = 'completed' THEN
        RAISE EXCEPTION 'not accepted before post';
    END IF;
    IF OLD.provider_status = 'none' AND NEW.provider_status NOT IN ('none', 'unknown', 'accepted', 'failed') THEN
        RAISE EXCEPTION 'status';
    END IF;
    IF OLD.provider_status = 'unknown' AND NEW.provider_status NOT IN ('unknown', 'accepted', 'failed') THEN
        RAISE EXCEPTION 'unknown transition';
    END IF;
    IF OLD.provider_status = 'accepted' AND NEW.provider_status NOT IN ('accepted', 'completed', 'failed') THEN
        RAISE EXCEPTION 'accepted transition';
    END IF;
    IF OLD.provider_status IN ('completed', 'failed') AND NEW.provider_status <> OLD.provider_status THEN
        RAISE EXCEPTION 'terminal';
    END IF;
    IF NEW.provider_status IN ('accepted', 'completed') AND NEW.external_id IS NULL THEN
        RAISE EXCEPTION 'external id required';
    END IF;
    IF OLD.external_id IS NOT NULL AND NEW.external_id IS DISTINCT FROM OLD.external_id THEN
        RAISE EXCEPTION 'external id changed';
    END IF;
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS provider_attempt_transition_trg ON provider_attempt;
CREATE TRIGGER provider_attempt_transition_trg
    BEFORE UPDATE ON provider_attempt
    FOR EACH ROW
    EXECUTE FUNCTION provider_attempt_transition();
