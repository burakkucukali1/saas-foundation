#!/usr/bin/env bash
# Provisions one database per service plus Keycloak's database. Idempotent:
#   - runs automatically on first start (docker-entrypoint-initdb.d, empty data volume);
#   - runs again with `pnpm infra:provision` to add new services, reset role passwords to the values in
#     .env and re-apply database, schema and default privileges, without deleting data. Grants on
#     existing tables are left as the migrations made them.
# Roles per service:
#   <service>_migrator  owns the database and its public schema; the ONLY role that runs migrations.
#   <service>_app       runtime role: DML only, never owner, no BYPASSRLS, so row-level security applies.
set -eo pipefail

SERVICES=(tenancy access entitlement audit notification billing)
# Optional, space-separated: more services to provision the same way (for example the sample service
# in tests: EXTRA_SERVICES=sample). Names are lowercase letters and digits, as `pnpm service:new` makes.
# Split on whitespace only (no glob expansion). Names of PostgreSQL's own databases, Keycloak and the
# services above are refused: provisioning would take over their ownership.
read -ra extras <<<"${EXTRA_SERVICES:-}"
for extra in "${extras[@]}"; do
  if [[ ! "$extra" =~ ^[a-z][a-z0-9]{1,29}$ ]]; then
    echo "Invalid service name in EXTRA_SERVICES: $extra" >&2
    exit 1
  fi
  case " postgres template0 template1 keycloak ${SERVICES[*]} " in
    *" $extra "*)
      echo "Reserved or duplicate service name in EXTRA_SERVICES: $extra" >&2
      exit 1
      ;;
  esac
  SERVICES+=("$extra")
done
ADMIN_USER="${POSTGRES_USER:-postgres}"

# Check every variable before changing anything, so a missing one cannot leave a half-provisioned server.
missing=()
for service in "${SERVICES[@]}"; do
  for kind in MIGRATOR APP; do
    var="${service^^}_${kind}_PASSWORD"
    [[ -n "${!var}" ]] || missing+=("$var")
  done
done
[[ -n "${KEYCLOAK_DB_PASSWORD}" ]] || missing+=(KEYCLOAK_DB_PASSWORD)
if ((${#missing[@]} > 0)); then
  echo "Missing variables: ${missing[*]}. Run 'pnpm env:init' and recreate the postgres container." >&2
  exit 1
fi

# Passwords never appear in process arguments: psql reads them from its environment with \getenv.
# log_min_error_statement=panic keeps a failing statement (with its password) out of the server log.
admin_psql() {
  PGOPTIONS='-c log_min_error_statement=panic' \
    psql -v ON_ERROR_STOP=1 --username "$ADMIN_USER" --no-password --quiet "$@"
}

# Least privilege on the maintenance databases: only roles with explicit grants may connect.
admin_psql --dbname postgres <<'SQL'
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
REVOKE ALL ON DATABASE template1 FROM PUBLIC;
SQL

provision_service() {
  local service="$1"
  local upper="${service^^}"

  admin_psql --dbname postgres \
    -v db="$service" \
    -v migrator="${service}_migrator" \
    -v app="${service}_app" \
    -v migrator_password_env="${upper}_MIGRATOR_PASSWORD" \
    -v app_password_env="${upper}_APP_PASSWORD" <<'SQL'
\getenv migrator_password :migrator_password_env
\getenv app_password :app_password_env
SELECT format('CREATE ROLE %I', :'migrator')
  WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'migrator') \gexec
SELECT format('CREATE ROLE %I', :'app')
  WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'app') \gexec

ALTER ROLE :"migrator" WITH LOGIN PASSWORD :'migrator_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;
ALTER ROLE :"app" WITH LOGIN PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;

-- Timeouts: a migration waiting for a lock must not block all traffic behind it; an app transaction
-- left open must not hold locks or a pooled connection. Migrations may override with SET LOCAL.
ALTER ROLE :"migrator" SET lock_timeout = '5s';
ALTER ROLE :"migrator" SET statement_timeout = '15min';
ALTER ROLE :"app" SET statement_timeout = '30s';
ALTER ROLE :"app" SET idle_in_transaction_session_timeout = '60s';

SELECT format('CREATE DATABASE %I OWNER %I', :'db', :'migrator')
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'db') \gexec
ALTER DATABASE :"db" OWNER TO :"migrator";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
REVOKE ALL ON DATABASE :"db" FROM :"app";
GRANT CONNECT ON DATABASE :"db" TO :"app";

\connect :"db"
ALTER SCHEMA public OWNER TO :"migrator";
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"app";
-- Default privileges apply to objects the migrator creates, in the public schema only (docs/adr/0005).
ALTER DEFAULT PRIVILEGES FOR ROLE :"migrator" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE :"migrator" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app";
ALTER DEFAULT PRIVILEGES FOR ROLE :"migrator" IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"app";
ALTER DEFAULT PRIVILEGES FOR ROLE :"migrator" IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO :"app";
-- Default privileges cover only objects created later. Grants on existing tables are deliberately not
-- re-applied: a migration may have revoked some on purpose (for example an append-only table).
SQL
}

for service in "${SERVICES[@]}"; do
  provision_service "$service"
done

admin_psql --dbname postgres <<'SQL'
\getenv password KEYCLOAK_DB_PASSWORD
SELECT 'CREATE ROLE keycloak' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'keycloak') \gexec
ALTER ROLE keycloak WITH LOGIN PASSWORD :'password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
SELECT 'CREATE DATABASE keycloak OWNER keycloak'
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'keycloak') \gexec
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
SQL

echo "Provisioned databases: ${SERVICES[*]} keycloak"
