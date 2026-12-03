# Quickstart & Validation Guide: Secure Inquiry Gateway

**Feature**: `001-secure-inquiry-gateway` | **Contract**: [contracts/openapi.yaml](./contracts/openapi.yaml)
| **Model**: [data-model.md](./data-model.md)

## Prerequisites

- Docker with Compose v2 (or Node.js 24 + npm for running without Docker)
- `curl` and optionally `jq`

## Setup

```bash
cp .env.example .env
# Generate a 32-byte key and put it in .env
sed -i "s|^AUDIT_ENCRYPTION_KEY=.*|AUDIT_ENCRYPTION_KEY=$(openssl rand -base64 32)|" .env
```

## Run

```bash
docker compose up --build -d        # container becomes "healthy" (SC-007)
# or, without Docker:
npm ci && npm run dev
```

## Validation scenarios

Each scenario lists the expected outcome and the spec items it proves. Base URL:
`http://localhost:3000`.

| # | Scenario | How | Expected |
|---|----------|-----|----------|
| 1 | Health | `GET /health` | 200 `{"status":"ok","circuitBreaker":"CLOSED"}` (FR-006) |
| 2 | PII redaction | `POST /secure-inquiry` with an email, `4111 1111 1111 1111` and `123-45-6789` | 200 after ~2 s; `redactedMessage` holds the 3 placeholders; `X-Request-Id` set (US1, FR-008–FR-011, FR-034) |
| 3 | Invalid checksum | message with `4111 1111 1111 1112` | number is not labeled `CREDIT_CARD` (US1-3) |
| 4 | Validation | missing `message`, extra field, malformed JSON, `userId` = `123456789` | 400, no values echoed, no audit entry (FR-002, FR-004, FR-029) |
| 5 | Size limit | body > 10 kb | 413 (FR-003) |
| 6 | Audit trail | `cat data/audit-log.json` | one entry per audited inquiry; `redactedMessage` plaintext; `encryptedOriginal` = `{iv, authTag, ciphertext}`; `id` equals `X-Request-Id` (US2, FR-024) |
| 7 | Decrypt (auditor) | `docker compose exec gateway node dist/cli/decrypt-audit.js <id>` | exact original message (FR-030) |
| 8 | AI failure | with `DEMO_MODE=true`, send header `x-simulate-failure: true` | 502 `{"message":"AI service error"}` after ~2 s, audited `ai_failure` (FR-015, FR-017) |
| 9 | Breaker opens | repeat scenario 8 three times, then send a normal request | 4th answer is 503 `{"message":"Service Busy"}` with `Retry-After`, in milliseconds, audited `circuit_open` (US3, FR-019, FR-020, SC-003) |
| 10 | Recovery | wait `CIRCUIT_RESET_TIMEOUT_MS`, send a normal request | trial succeeds → 200, `/health` shows `CLOSED` (FR-021) |
| 11 | Header ignored outside demo | `DEMO_MODE=false` + header | 200 (US4-3) |
| 12 | Refuse to start | empty or short `AUDIT_ENCRYPTION_KEY` | process exits with `invalid_configuration`, key not printed (FR-026, SC-008) |
| 13 | Logs stay clean | `docker compose logs gateway` | no emails, card numbers or SSNs, only ids, outcomes and counts (FR-031) |

Example requests:

```bash
curl -i -X POST http://localhost:3000/secure-inquiry \
  -H 'content-type: application/json' \
  -d '{"userId":"user-42","message":"Email jane.doe@example.com, card 4111 1111 1111 1111, SSN 123-45-6789"}'

# Measure the fast-fail path while the breaker is open (expect well under 0.05 s)
curl -s -o /dev/null -w '%{http_code} %{time_total}s\n' -X POST http://localhost:3000/secure-inquiry \
  -H 'content-type: application/json' -d '{"userId":"user-42","message":"hello"}'
```

## Automated validation

```bash
npm run check      # typecheck + lint (incl. ReDoS rules) + all tests
npm run test:coverage
```
