-- A role's names, one per language (docs/adr/0060). The column `name` keeps its values, its form and its
-- unique constraint, and is the role's key from now on: made once, never changed. Renaming it would
-- break the instances of the version before while they are being replaced.
COMMENT ON COLUMN roles.name IS 'The role''s key: stable, for programs and the audit trail (docs/adr/0060)';

-- NULL only for a role an older instance makes after this migration: its key is its name then, as the
-- store reads it. Every language has to be there, so a later one needs a migration of its own.
ALTER TABLE roles
  ADD COLUMN names jsonb CONSTRAINT roles_names_valid CHECK (
    jsonb_typeof(names) = 'object'
    AND names ?& ARRAY['en', 'de', 'tr']
    AND jsonb_typeof(names -> 'en') = 'string'
    AND jsonb_typeof(names -> 'de') = 'string'
    AND jsonb_typeof(names -> 'tr') = 'string'
    AND char_length(names ->> 'en') BETWEEN 1 AND 63
    AND char_length(names ->> 'de') BETWEEN 1 AND 63
    AND char_length(names ->> 'tr') BETWEEN 1 AND 63
  );

-- NO FORCE: the owner of the table sees every tenant's rows in this transaction only (docs/adr/0011).
-- The one name a role had until now is its name in every language.
ALTER TABLE roles NO FORCE ROW LEVEL SECURITY;
UPDATE roles SET names = jsonb_build_object('en', name, 'de', name, 'tr', name);
ALTER TABLE roles FORCE ROW LEVEL SECURITY;

-- Two roles of a tenant never read the same in a language, whatever the case. pg_c_utf8 folds the same
-- on every cluster; the Turkish I and İ are ı and i in lowercase. The store maps a violation of an index
-- called roles_name_… to a conflict.
CREATE UNIQUE INDEX roles_name_en_unique ON roles (tenant_id, lower((names ->> 'en') COLLATE pg_c_utf8));
CREATE UNIQUE INDEX roles_name_de_unique ON roles (tenant_id, lower((names ->> 'de') COLLATE pg_c_utf8));
CREATE UNIQUE INDEX roles_name_tr_unique ON roles
  (tenant_id, lower(translate(names ->> 'tr', 'Iİ', 'ıi') COLLATE pg_c_utf8));
