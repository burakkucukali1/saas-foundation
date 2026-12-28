#!/usr/bin/env bash
# Provisions the broker for the services (docs/adr/0012). Idempotent; runs inside the rabbitmq
# container after every `pnpm infra:up` and with `pnpm infra:provision`, and in tests
# (@workspace/testing startTestRabbitMq).
#   - the `events` topic exchange (definitions.json), which services may use but not change;
#   - one user per service, without tags (no management UI), whose password is reset to the value
#     in RABBITMQ_<SERVICE>_PASSWORD on every run.
# Permissions of a service user `<s>` on the default virtual host:
#   configure ^<s>\..*$            declare and delete only its own exchanges and queues
#   write     ^(events|<s>\..*)$   publish to `events` and its own exchanges; bind its own queues
#   read      ^(events|<s>\..*)$   bind to `events`; consume only its own queues
#   topic     events: write ^<s>\. publish only event types that start with its own name
# The default exchange (amq.default) is not granted, so no service can put a message straight into
# another service's queue.
set -eo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICES=(tenancy access entitlement audit notification billing)
# A service user named like the administrator or guest would have its permissions and tags replaced.
for service in "${SERVICES[@]}"; do
  case " guest ${RABBITMQ_DEFAULT_USER:-admin} " in
    *" $service "*)
      echo "Service name is the broker administrator or guest: $service" >&2
      exit 1
      ;;
  esac
done
# Optional, space-separated: more services to provision the same way (tests: EXTRA_SERVICES=sample).
# Same name rule as the PostgreSQL provisioning script; the administrator and guest are refused.
read -ra extras <<<"${EXTRA_SERVICES:-}"
for extra in "${extras[@]}"; do
  if [[ ! "$extra" =~ ^[a-z][a-z0-9]{1,29}$ ]]; then
    echo "Invalid service name in EXTRA_SERVICES: $extra" >&2
    exit 1
  fi
  case " guest ${RABBITMQ_DEFAULT_USER:-admin} ${SERVICES[*]} " in
    *" $extra "*)
      echo "Reserved or duplicate service name in EXTRA_SERVICES: $extra" >&2
      exit 1
      ;;
  esac
  SERVICES+=("$extra")
done

# Check every variable before changing anything.
missing=()
for service in "${SERVICES[@]}"; do
  var="RABBITMQ_${service^^}_PASSWORD"
  [[ -n "${!var}" ]] || missing+=("$var")
done
if ((${#missing[@]} > 0)); then
  echo "Missing variables: ${missing[*]}. Run 'pnpm env:init' and recreate the rabbitmq container." >&2
  exit 1
fi

rabbitmqctl -q await_startup
rabbitmqctl -q import_definitions "$DIR/definitions.json"

existing="$(rabbitmqctl -q list_users --no-table-headers | cut -f1)"
for service in "${SERVICES[@]}"; do
  var="RABBITMQ_${service^^}_PASSWORD"
  # Passwords go through standard input, never through process arguments.
  if grep -qxF "$service" <<<"$existing"; then
    printf '%s\n' "${!var}" | rabbitmqctl -q change_password "$service"
  else
    printf '%s\n' "${!var}" | rabbitmqctl -q add_user "$service"
  fi
  rabbitmqctl -q set_user_tags "$service"
  rabbitmqctl -q set_permissions -p / "$service" "^${service}\\..*\$" "^(events|${service}\\..*)\$" "^(events|${service}\\..*)\$"
  rabbitmqctl -q set_topic_permissions -p / "$service" events "^${service}\\." '.*'
done
echo "RabbitMQ provisioned: exchange events; users ${SERVICES[*]}."
