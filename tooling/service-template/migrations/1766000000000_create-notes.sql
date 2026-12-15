-- Notes of the __name__ service. Owned by the migrator; the app role gets DML through default privileges.
-- Tenant-neutral until Stage 5, which adds tenant_id, row-level security (ENABLE and FORCE, a policy
-- on app.tenant_id) and an index led by tenant_id, to the template and the services made from it.
CREATE TABLE notes (
  id uuid PRIMARY KEY,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 10000),
  created_at timestamptz NOT NULL
);

CREATE INDEX notes_created_at_idx ON notes (created_at DESC, id DESC);
