# Data Model: Secure Inquiry Gateway

**Feature**: `001-secure-inquiry-gateway` | **Date**: 2026-12-03 | **Spec**: [spec.md](./spec.md)

## InquiryRequest (HTTP body of `POST /secure-inquiry`)

| Field | Type | Rules | Spec |
|-------|------|-------|------|
| `userId` | string | 1–64 chars from `[A-Za-z0-9._-]`; must contain no detectable PII (the sanitizer finds nothing) | FR-001, FR-004 |
| `message` | string | non-empty and not only whitespace | FR-001 |

- Unknown fields → 400. Non-JSON content type or malformed JSON → 400. Body > 10 kb → 413.
- The `message` is transient. It is never stored or logged in plaintext.

## SanitizationResult (in memory)

| Field | Type | Notes |
|-------|------|-------|
| `redacted` | string | canonicalized text with placeholders `<REDACTED: EMAIL>`, `<REDACTED: CREDIT_CARD>`, `<REDACTED: SSN>` |
| `counts` | `{ EMAIL: number, CREDIT_CARD: number, SSN: number }` | number of replacements per type; safe to log |

Processing order (FR-007–FR-011): canonicalize (NFKC, remove `\p{Cf}`) → emails → credit cards →
SSNs.

## EncryptedPayload

| Field | Type | Rules |
|-------|------|-------|
| `iv` | base64 string | 12 random bytes, unique per entry |
| `authTag` | base64 string | 16 bytes (GCM tag) |
| `ciphertext` | base64 string | AES-256-GCM encryption of the UTF-8 original message |

- Additional authenticated data (AAD) = the owning `AuditEntry.id` (not stored twice). Decrypting
  with a different id fails.
- Any modification of `iv`, `authTag`, `ciphertext` or the id makes decryption fail.

## AuditEntry (persisted)

| Field | Type | Rules |
|-------|------|-------|
| `id` | string (UUID v4) | equals the response `X-Request-Id`; unique |
| `userId` | string | as validated in InquiryRequest |
| `timestamp` | string | ISO-8601 UTC, time the inquiry was received |
| `outcome` | `"success"` \| `"ai_failure"` \| `"circuit_open"` | result of the AI step |
| `redactedMessage` | string | plaintext output of the sanitizer |
| `encryptedOriginal` | EncryptedPayload | the exact original message, encrypted |

Example:

```json
{
  "id": "2f1c9b0e-7f4c-4a8e-9a39-6f7a0d2b1c55",
  "userId": "user-42",
  "timestamp": "2026-12-03T18:04:05.123Z",
  "outcome": "success",
  "redactedMessage": "Mail <REDACTED: EMAIL>, card <REDACTED: CREDIT_CARD>, ssn <REDACTED: SSN>",
  "encryptedOriginal": {
    "iv": "q5mF0Pq3t1a8m0Zx",
    "authTag": "3m2d0cF1oG9a2zX7s8Qw1A==",
    "ciphertext": "…base64…"
  }
}
```

## AuditLogFile (`data/audit-log.json`)

- A JSON array of AuditEntry, pretty-printed (2 spaces), file mode `0600`.
- Invariants:
  - The file is always a complete, valid JSON array: writes go to a temp file that is then
    renamed over it.
  - Entries are appended in completion order by a single serialized writer.
  - Only validated inquiries produce entries (FR-029).
- Startup: a missing file is created as `[]`. An unreadable or non-array file aborts startup
  (fail closed).

## CircuitBreaker (in memory)

| Field | Type | Notes |
|-------|------|-------|
| `state` | `CLOSED` \| `OPEN` \| `HALF_OPEN` | starts `CLOSED` |
| `consecutiveFailures` | integer | reset by any success and on closing |
| `openedAt` | epoch ms | set when entering `OPEN` |
| `trialInFlight` | boolean | at most one call while `HALF_OPEN` |
| `epoch` | integer | incremented on every transition; stale results are ignored |

```mermaid
stateDiagram-v2
    [*] --> CLOSED
    CLOSED --> CLOSED: success (failures = 0) / failure (failures < 3)
    CLOSED --> OPEN: 3rd consecutive failure
    OPEN --> OPEN: request before reset timeout → 503 + Retry-After
    OPEN --> HALF_OPEN: first access after CIRCUIT_RESET_TIMEOUT_MS
    HALF_OPEN --> CLOSED: trial succeeds
    HALF_OPEN --> OPEN: trial fails (timer restarts)
    HALF_OPEN --> HALF_OPEN: other requests while trial runs → 503
```

| From | Event | To | Side effects |
|------|-------|----|--------------|
| CLOSED | success | CLOSED | failures = 0 |
| CLOSED | failure, failures + 1 < 3 | CLOSED | failures + 1 |
| CLOSED | failure, failures + 1 = 3 | OPEN | openedAt = now |
| OPEN | request, now − openedAt < reset | OPEN | reject: `Retry-After = ceil(remaining / 1000)`, min 1 |
| OPEN | access, now − openedAt ≥ reset | HALF_OPEN | trial slot available |
| HALF_OPEN | request, no trial running | HALF_OPEN | trial starts |
| HALF_OPEN | request, trial running | HALF_OPEN | reject: `Retry-After = 1` |
| HALF_OPEN | trial success | CLOSED | failures = 0 |
| HALF_OPEN | trial failure | OPEN | openedAt = now |
| any | result from an older epoch | unchanged | ignored |

## Configuration

See [research.md R16](./research.md#r16-configuration) for variables, defaults and rules.
Invalid configuration prevents startup and the error never contains the offending value.

## HTTP responses

See [contracts/openapi.yaml](./contracts/openapi.yaml).

| Situation | Status | Body |
|-----------|--------|------|
| Success | 200 | `{ "answer": "Generated Answer.", "redactedMessage": "…" }` |
| Invalid body / JSON / content type / userId with PII | 400 | `{ "message": "Invalid request body", "errors": [{ "field", "message" }] }` or `{ "message": "Invalid JSON body" }` |
| Body > 10 kb | 413 | `{ "message": "Payload Too Large" }` |
| Audit write failure or unexpected error | 500 | `{ "message": "Internal Server Error" }` |
| AI failure (breaker CLOSED) | 502 | `{ "message": "AI service error" }` |
| Breaker OPEN / trial busy | 503 + `Retry-After` | `{ "message": "Service Busy" }` |

Every response carries `X-Request-Id`.
