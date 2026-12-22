-- Row level security, and the two kinds of role that meet it. Every problem below is deliberate.
--
--   1. tickets has row level security enabled with a policy that shows a row only when its owner
--      column equals the connected role. It holds 300 rows: 150 owned by 'alice', 150 by 'bob',
--      and nobody is called tenant_blind, so that role sees none of them.
--   2. tenant_blind is an ordinary LOGIN role with SELECT on everything and no BYPASSRLS. To it
--      tickets looks empty, which up to 0.4.5 dbtruth reported as a confirmed dead_table, and a
--      join into tickets as rejected: findings about the data that are really findings about the
--      connected role.
--   3. tickets_owner owns tickets, and tickets does NOT force row level security, so the owner
--      bypasses its own policy and sees all 300 rows. That is the third bypass case, beside a
--      superuser and a role with BYPASSRLS, and the one that is easy to get wrong.
--   4. forced is the same shape with FORCE ROW LEVEL SECURITY, so even its owner is filtered. It
--      exists so a test can tell "owner" from "owner of a table that does not force it".
--   5. agents has no policy at all and is readable by everyone: the control, which must keep
--      measuring exactly as it did.
--   6. tickets.subject holds canary-pii, and the column is high cardinality, so it is hidden by
--      the ordinary rule. Nothing here depends on a value being shown.
--   7. tickets_team is a member of tickets_owner that inherits its privileges, and Postgres counts
--      such a member as the owner: it bypasses the policy on tickets and is filtered by forced's,
--      as tickets_owner is. Up to 0.6.0 dbtruth compared the owner with the connected role alone
--      and told tickets_team that both relations were filtered.
--   8. tickets_auditor is a member of tickets_owner too, but NOINHERIT: without SET ROLE it has none
--      of the owner's privileges, so both policies filter it, as they filter tenant_blind.
--   9. rls_bypasser has BYPASSRLS, the bypass that does not depend on the relation at all: it reads
--      every row of both, forced included.
--
-- Autovacuum is off on every table here, so nothing changes the catalog's row estimates behind a
-- test's back.
CREATE DATABASE rls;
\connect rls

CREATE TABLE agents (
  id   integer PRIMARY KEY,
  name text NOT NULL
) WITH (autovacuum_enabled = false);

INSERT INTO agents (id, name)
SELECT i, 'agent ' || i FROM generate_series(1, 20) AS i;

CREATE TABLE tickets (
  id       integer PRIMARY KEY,
  agent_id integer NOT NULL REFERENCES agents (id),
  owner    text NOT NULL,
  subject  text NOT NULL
) WITH (autovacuum_enabled = false);

INSERT INTO tickets (id, agent_id, owner, subject)
SELECT i,
       1 + (i % 20),
       CASE WHEN i % 2 = 0 THEN 'alice' ELSE 'bob' END,
       'canary-pii subject ' || i
  FROM generate_series(1, 300) AS i;

CREATE TABLE forced (
  id    integer PRIMARY KEY,
  owner text NOT NULL
) WITH (autovacuum_enabled = false);

INSERT INTO forced (id, owner)
SELECT i, 'alice' FROM generate_series(1, 50) AS i;

ANALYZE;

-- The role that every policy filters: no BYPASSRLS, owns nothing here.
CREATE ROLE tenant_blind LOGIN PASSWORD 'tenant_blind';
GRANT USAGE ON SCHEMA public TO tenant_blind;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO tenant_blind;

-- The role that owns tickets. Without FORCE, an owner bypasses its own policy.
CREATE ROLE tickets_owner LOGIN PASSWORD 'tickets_owner';
GRANT USAGE ON SCHEMA public TO tickets_owner;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO tickets_owner;

-- A member of the owning role that inherits its privileges, which include SELECT: no grant of its own.
CREATE ROLE tickets_team LOGIN PASSWORD 'tickets_team' IN ROLE tickets_owner;

-- A member that does not inherit them, so it reads by grants of its own, as any other role.
CREATE ROLE tickets_auditor LOGIN NOINHERIT PASSWORD 'tickets_auditor' IN ROLE tickets_owner;
GRANT USAGE ON SCHEMA public TO tickets_auditor;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO tickets_auditor;

-- A role every policy passes over, whoever owns the relation and whatever it forces.
CREATE ROLE rls_bypasser LOGIN BYPASSRLS PASSWORD 'rls_bypasser';
GRANT USAGE ON SCHEMA public TO rls_bypasser;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO rls_bypasser;

ALTER TABLE tickets OWNER TO tickets_owner;
ALTER TABLE forced OWNER TO tickets_owner;

ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY tickets_own_rows ON tickets FOR SELECT USING (owner = current_user);

ALTER TABLE forced ENABLE ROW LEVEL SECURITY;
ALTER TABLE forced FORCE ROW LEVEL SECURITY;
CREATE POLICY forced_own_rows ON forced FOR SELECT USING (owner = current_user);
