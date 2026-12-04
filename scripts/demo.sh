#!/usr/bin/env bash
# Guided walkthrough of the Guardian Integration Gateway, used for the recorded demo video.
# Every step prints a title, the exact command and its result, then waits for Enter.
#
#   scripts/demo.sh [--fresh] [--no-pause]
#
#   --fresh     move the existing data/audit-log.json to a timestamped backup first
#   --no-pause  run straight through (rehearsal / CI)
#
# Requirements: docker compose, curl, python3, a .env with a valid key and DEMO_MODE=true.
set -euo pipefail
cd "$(dirname "$0")/.."

PAUSE=true
FRESH=false
for arg in "$@"; do
  case "$arg" in
    --fresh) FRESH=true ;;
    --no-pause) PAUSE=false ;;
    -h | --help) sed -n '2,11p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

bold=$'\e[1m' dim=$'\e[2m' cyan=$'\e[36m' yellow=$'\e[33m' green=$'\e[32m' red=$'\e[31m' reset=$'\e[0m'

env_value() { grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- || true; }
step() { printf '\n%s━━━ %s ━━━%s\n' "$cyan$bold" "$1" "$reset"; }
note() { printf '%s%s%s\n' "$dim" "$1" "$reset"; }
show() { printf '%s$ %s%s\n' "$yellow" "$1" "$reset"; }
pause() { if $PAUSE; then read -rp "${dim}↵ continue${reset} " _ || true; fi; }
pretty() {
  if command -v jq >/dev/null 2>&1; then jq -C . 2>/dev/null || cat; else python3 -m json.tool 2>/dev/null || cat; fi
}

# ---- preconditions ----------------------------------------------------------------------------
for tool in docker curl python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "${red}Missing tool: $tool${reset}" >&2; exit 1; }
done
if [[ ! -f .env ]]; then
  echo "${red}No .env found.${reset} Run: cp .env.example .env && generate AUDIT_ENCRYPTION_KEY (see README)." >&2
  exit 1
fi
if [[ "$(env_value DEMO_MODE)" != "true" ]]; then
  echo "${red}DEMO_MODE must be true in .env for the failure simulation.${reset}" >&2
  echo "Edit .env (DEMO_MODE=true, CIRCUIT_RESET_TIMEOUT_MS=10000 recommended) and re-run." >&2
  exit 1
fi

BASE_URL="http://localhost:$(env_value HOST_PORT | grep -E '^[0-9]+$' || echo 3000)"
RESET_MS="$(env_value CIRCUIT_RESET_TIMEOUT_MS)"
RESET_MS="${RESET_MS:-30000}"
AUDIT_FILE="data/audit-log.json"
LAST_REQUEST_ID=""

audit_count() { python3 -c "import json;print(len(json.load(open('$AUDIT_FILE'))))" 2>/dev/null || echo 0; }

# inquiry <json-body> [extra curl args...]: POST /secure-inquiry and print status, time, headers, body
inquiry() {
  local body=$1
  shift
  local shown_body=$body
  ((${#body} > 160)) && shown_body="<${#body}-byte body>"
  local extra="" arg
  for arg in "$@"; do
    if [[ $arg == *" "* ]]; then extra+=" '$arg'"; else extra+=" $arg"; fi
  done
  show "curl -X POST $BASE_URL/secure-inquiry -H 'content-type: application/json'$extra -d '$shown_body'"

  local headers out meta code seconds retry
  headers=$(mktemp)
  out=$(mktemp)
  meta=$(curl -s -o "$out" -D "$headers" -w '%{http_code} %{time_total}' -X POST "$BASE_URL/secure-inquiry" \
    -H 'content-type: application/json' "$@" --data-binary "$body" || echo "000 0")
  code=${meta% *}
  seconds=${meta#* }
  LAST_REQUEST_ID=$(grep -i '^x-request-id:' "$headers" | tr -d '\r' | cut -d' ' -f2 || true)
  retry=$(grep -i '^retry-after:' "$headers" | tr -d '\r' | cut -d' ' -f2 || true)

  local color=$green
  [[ $code == 2* ]] || color=$red
  printf '%s→ HTTP %s%s in %ss   X-Request-Id: %s%s\n' "$bold$color" "$code" "$reset$bold" "$seconds" \
    "$LAST_REQUEST_ID" "${retry:+   Retry-After: ${retry}s}$reset"
  pretty <"$out"
  rm -f "$headers" "$out"
}

# =============================================================================================
step "1. Start the gateway with Docker (non-root, read-only filesystem, health check)"
show "docker compose up --build -d"
docker compose up --build -d
note "waiting for the container health check..."
container=$(docker compose ps -q gateway)
for _ in $(seq 1 60); do
  [[ "$(docker inspect -f '{{.State.Health.Status}}' "$container" 2>/dev/null)" == "healthy" ]] && break
  sleep 1
done
show "docker compose ps"
docker compose ps --format 'table {{.Name}}\t{{.Status}}\t{{.Ports}}'
show "curl $BASE_URL/health"
curl -s "$BASE_URL/health" | pretty
if $FRESH && [[ -f $AUDIT_FILE ]]; then
  backup="data/audit-log.$(date +%Y%m%d-%H%M%S).bak.json"
  mv "$AUDIT_FILE" "$backup"
  note "previous audit log moved to $backup"
fi
pause

# =============================================================================================
step "2. PII is redacted before the AI call (emails → cards → SSNs)"
inquiry '{"userId":"user-42","message":"Hi, I am Jane. Email jane.doe@example.com, card 4111 1111 1111 1111, SSN 123-45-6789. Can you help me?"}'
PII_REQUEST_ID=$LAST_REQUEST_ID
note "~2 s = the mock AI call. The AI only received the redactedMessage shown above."
pause

# =============================================================================================
step "3. Audit log: redacted text in plaintext, original only AES-256-GCM encrypted"
if command -v jq >/dev/null 2>&1; then
  last_entry="jq -C '.[-1]' $AUDIT_FILE"
else
  last_entry="python3 -c \"import json; print(json.dumps(json.load(open('$AUDIT_FILE'))[-1], indent=2))\""
fi
show "$last_entry"
eval "$last_entry"
note "id = the X-Request-Id of the previous response ($PII_REQUEST_ID)"
pause

step "3b. Only an authorized auditor with the key can decrypt one entry"
show "docker compose exec gateway node dist/cli/decrypt-audit.js $PII_REQUEST_ID"
docker compose exec -T gateway node dist/cli/decrypt-audit.js "$PII_REQUEST_ID" | pretty
pause

step "3c. A number that fails the Luhn check is not treated as a card"
inquiry '{"userId":"user-42","message":"My order number is 4111 1111 1111 1112"}'
pause

# =============================================================================================
step "4. Input validation (zod, 10 kb limit): rejected requests are not audited"
before=$(audit_count)
inquiry '{"userId":"123456789","message":"hello"}'
inquiry '{"userId":"user-42","message":"broken json'
inquiry "{\"userId\":\"user-42\",\"message\":\"$(head -c 11000 /dev/zero | tr '\0' 'a')\"}"
note "audit entries before: $before, after: $(audit_count)"
pause

# =============================================================================================
step "5. Circuit breaker: 3 consecutive AI failures (x-simulate-failure, DEMO_MODE only)"
for attempt in 1 2 3; do
  note "failure $attempt/3"
  inquiry '{"userId":"user-42","message":"hello"}' -H 'x-simulate-failure: true'
done
pause

step "5b. Breaker OPEN: instant 503 'Service Busy' (no 2 s wait, AI not called)"
inquiry '{"userId":"user-42","message":"hello"}'
show "curl $BASE_URL/health"
curl -s "$BASE_URL/health" | pretty
show "docker compose logs gateway | grep circuit_state_change"
docker compose logs --no-log-prefix gateway | grep circuit_state_change | tail -1 | pretty || true
pause

# =============================================================================================
step "6. Recovery: after CIRCUIT_RESET_TIMEOUT_MS one trial call is allowed (HALF_OPEN)"
seconds=$(((RESET_MS + 999) / 1000))
for ((left = seconds; left > 0; left--)); do
  printf '\r%swaiting %2ss for the reset timeout...%s' "$dim" "$left" "$reset"
  sleep 1
done
printf '\n'
inquiry '{"userId":"user-42","message":"hello again"}'
show "curl $BASE_URL/health"
curl -s "$BASE_URL/health" | pretty
show "docker compose logs gateway | grep circuit_state_change"
docker compose logs --no-log-prefix gateway | grep circuit_state_change | tail -3 || true
pause

# =============================================================================================
step "7. Logs never contain the original message"
show "docker compose logs gateway | grep -cE 'jane|4111 1111 1111 1111|123-45-6789'"
docker compose logs --no-log-prefix gateway | grep -cE 'jane|4111 1111 1111 1111|123-45-6789' || true
show "docker compose logs gateway | tail -3"
docker compose logs --no-log-prefix gateway | tail -3
pause

# =============================================================================================
step "8. Automated tests (unit, integration, e2e) + typecheck + ReDoS lint"
if [[ -d node_modules ]]; then
  show "npm run check"
  npm run check --silent 2>&1 | grep -E 'Test Files|Tests |error' || true
else
  note "node_modules not installed: run 'npm ci' first to show the test suite"
fi

step "Done"
note "Specs: specs/001-secure-inquiry-gateway · AI workflow: docs/AI_WORKFLOW.md · Commits: git log --oneline"
