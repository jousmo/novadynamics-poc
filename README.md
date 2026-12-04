# The Guardian Integration Gateway

A secure middleware service. It strips personal data (emails, credit card numbers, SSNs) from a
message **before** the message reaches an external AI. It keeps an **encrypted audit trail** and
protects callers with a **self-built circuit breaker**.

**Stack**: Node.js 24 · TypeScript (strict) · Express 5 · zod · AES-256-GCM (`node:crypto`) ·
Vitest · Docker.

**Built with**: Spec-Driven Development (GitHub Spec Kit) and Claude Code.
See [docs/AI_WORKFLOW.md](docs/AI_WORKFLOW.md).

**Demo video**: [`docs/demo.mp4`](docs/demo.mp4), a recorded walkthrough of the local environment.

---

## How it works

```mermaid
flowchart LR
    C([Client]) -->|POST /secure-inquiry| V{Validate<br/>zod · 10 kb}
    V -->|400 / 413| C
    V --> S[1 · Sanitize<br/>emails → cards → SSNs]
    S --> B{Circuit breaker}
    B -->|CLOSED / trial| AI[2 · Mock AI<br/>redacted text only]
    B -->|OPEN| L
    AI --> L[(3 · Audit log<br/>redacted + AES-256-GCM original)]
    L -->|200 · 502 · 503| C
```

1. **Sanitization**: a pure module canonicalizes the text (Unicode NFKC, invisible characters
   removed), then replaces emails, Luhn-valid card numbers (13–19 digits, optional single spaces
   or dashes) and SSNs (`XXX-XX-XXXX`, `XXX XX XXXX`, or exactly 9 digits that are not part of a
   longer number). The replacements are `<REDACTED: EMAIL>`, `<REDACTED: CREDIT_CARD>` and
   `<REDACTED: SSN>`, applied in that order.
2. **Mock AI call**: waits 2 s (`setTimeout`) and returns `"Generated Answer."`. It receives **only
   the redacted message**. Every call has a timeout and goes through the circuit breaker.
3. **Audit log**: one entry per inquiry in `data/audit-log.json`. The redacted message is stored
   in plaintext; the original is stored only AES-256-GCM-encrypted. Writes are atomic and
   serialized. If the audit write fails, the request fails (**fail closed**, HTTP 500).

**The twist**: after 3 consecutive AI failures the breaker opens. Requests then get
`503 {"message": "Service Busy"}` **in a few milliseconds** instead of waiting 2 s each. After
`CIRCUIT_RESET_TIMEOUT_MS` the breaker lets one trial call through. A success closes it; a failure
opens it again.

---

## Quickstart (Docker)

```bash
cp .env.example .env
# The service refuses to start without a valid 32-byte key:
sed -i "s|^AUDIT_ENCRYPTION_KEY=.*|AUDIT_ENCRYPTION_KEY=$(openssl rand -base64 32)|" .env

docker compose up --build -d
docker compose ps                     # STATUS shows "(healthy)"
curl http://localhost:3000/health     # {"status":"ok","circuitBreaker":"CLOSED"}
```

```bash
curl -i -X POST http://localhost:3000/secure-inquiry \
  -H 'content-type: application/json' \
  -d '{"userId":"user-42","message":"Email jane.doe@example.com, card 4111 1111 1111 1111, SSN 123-45-6789"}'
```

```http
HTTP/1.1 200 OK
X-Request-Id: 668a4978-ddc5-4d87-bb2d-3b63b31975fa

{"answer":"Generated Answer.","redactedMessage":"Email <REDACTED: EMAIL>, card <REDACTED: CREDIT_CARD>, SSN <REDACTED: SSN>"}
```

**Without Docker**: `npm ci && npm run dev`. Node 24 runs the TypeScript sources directly and
reads `.env`.

**Demo the breaker**: set `DEMO_MODE=true` in `.env`, then `docker compose up -d`, then send
`x-simulate-failure: true` three times:

```bash
for i in 1 2 3; do
  curl -s -X POST localhost:3000/secure-inquiry -H 'content-type: application/json' \
    -H 'x-simulate-failure: true' -d '{"userId":"u1","message":"hi"}'; echo
done   # 3 × 502 {"message":"AI service error"} (≈2 s each)

curl -s -w ' %{http_code} in %{time_total}s\n' -X POST localhost:3000/secure-inquiry \
  -H 'content-type: application/json' -d '{"userId":"u1","message":"hi"}'
# {"message":"Service Busy"} 503 in 0.004s   (+ Retry-After header)
```

---

## API

Full contract: [`specs/001-secure-inquiry-gateway/contracts/openapi.yaml`](specs/001-secure-inquiry-gateway/contracts/openapi.yaml).

### `POST /secure-inquiry`

Body: `{ "userId": string, "message": string }`. No other fields are allowed, and the body is
limited to 10 kb.

- `userId`: an opaque id, 1–64 characters from `[A-Za-z0-9._-]`. It must not contain PII,
  because it is stored in plaintext.
- `message`: must not be blank.

| Status | When | Body |
|--------|------|------|
| 200 | AI answered | `{ "answer": "Generated Answer.", "redactedMessage": "…" }` |
| 400 | Invalid body or JSON, or a `userId` with PII. Values are never echoed. | `{ "message": "Invalid request body", "errors": [{ "field", "message" }] }` |
| 413 | Body larger than 10 kb | `{ "message": "Payload Too Large" }` |
| 500 | Audit entry could not be written (fail closed) | `{ "message": "Internal Server Error" }` |
| 502 | AI failed or timed out (breaker CLOSED) | `{ "message": "AI service error" }` |
| 503 | Breaker OPEN, answered immediately, with a `Retry-After` header | `{ "message": "Service Busy" }` |

Every response carries `X-Request-Id`. For audited inquiries it is the audit entry id.
`x-simulate-failure: true` forces an AI failure, but **only when `DEMO_MODE=true`**.

### `GET /health`

Returns `200 {"status":"ok","circuitBreaker":"CLOSED|OPEN|HALF_OPEN"}`. It is used by the Docker
`HEALTHCHECK`. It is a liveness probe, so it stays 200 while the breaker is open.

---

## Configuration

All settings are environment variables. Copy `.env.example` to `.env` (gitignored). Invalid values
stop the process at startup, and the error never prints the value.

| Variable | Default | Rule |
|----------|---------|------|
| `AUDIT_ENCRYPTION_KEY` | **required** | base64 of exactly 32 bytes (`openssl rand -base64 32`) |
| `PORT` | `3000` | 1–65535 |
| `AUDIT_LOG_PATH` | `data/audit-log.json` | path of the JSON audit log |
| `MOCK_AI_DELAY_MS` | `2000` | 0–60000 |
| `MOCK_AI_FAILURE_RATE` | `0` | 0–1 (probability of an AI failure) |
| `AI_TIMEOUT_MS` | `5000` | a slower AI call counts as a failure |
| `CIRCUIT_RESET_TIMEOUT_MS` | `30000` | time OPEN before a HALF_OPEN trial |
| `DEMO_MODE` | `false` | `true` enables the `x-simulate-failure` header |
| `HOST_PORT` | `3000` | (compose only) host port mapping |

---

## Security design

| Concern | Design |
|---------|--------|
| PII never reaches the AI | The AI client receives `sanitize(message).redacted` only. A test spy proves the "external" AI never sees raw values. |
| Detection bypasses | NFKC folds full-width digits and `＠` to ASCII. Zero-width characters, soft hyphens and bidi controls are removed before matching. |
| Card accuracy | Linear scan of digit groups with Luhn validation. The longest valid span wins, so a card followed by a CVV or expiry is still caught. Numbers longer than 19 digits are never matched. |
| ReDoS | Bounded quantifiers and no nested quantifiers. Cards use no backtracking regex at all. `eslint-plugin-regexp` fails the build on super-linear patterns. Adversarial 10 kb inputs finish in about 5 ms (budget 50 ms). |
| Logs and errors | Logs hold JSON lines with ids, outcomes and redaction counts only. JSON parse errors (whose V8 messages quote the raw body) are never logged or echoed. Unknown field names and URL paths are not echoed either. |
| Encryption at rest | AES-256-GCM with a random 96-bit IV per entry and a 128-bit auth tag. **AAD = entry id**, so a ciphertext cannot be moved to another entry. The key is held as a `KeyObject` and must be canonical base64 of exactly 32 bytes. |
| Audit integrity | Temp file (`0600`) + `fsync` + `rename` (atomic), through a single serialized writer. 50 concurrent requests produce 50 intact entries. Any write error means HTTP 500 and no answer is returned. |
| Startup | The process refuses to start with a missing or invalid key, an invalid setting, or an unusable or corrupt audit log. |
| Container | Non-root `node` user, read-only root filesystem, `cap_drop: ALL`, `no-new-privileges`, code owned by root, production dependencies only. |
| Demo switches | `x-simulate-failure` is ignored unless `DEMO_MODE=true`. |

Auditors can decrypt **one** entry with the key:

```bash
docker compose exec gateway node dist/cli/decrypt-audit.js <X-Request-Id>
```

---

## Circuit breaker

The breaker is implemented in-house, in [`src/resilience/circuit-breaker.ts`](src/resilience/circuit-breaker.ts).

```mermaid
stateDiagram-v2
    [*] --> CLOSED
    CLOSED --> OPEN: 3rd consecutive failure
    OPEN --> HALF_OPEN: after CIRCUIT_RESET_TIMEOUT_MS
    HALF_OPEN --> CLOSED: trial succeeds
    HALF_OPEN --> OPEN: trial fails (timer restarts)
```

- While OPEN the AI is **not called**. The response is 503 with `Retry-After` set to the remaining
  seconds, and the inquiry is still audited as `circuit_open`.
- HALF_OPEN lets exactly one trial through; concurrent requests get 503.
- Any success resets the failure count. AI timeouts count as failures.
- Each state change bumps an epoch. A late result from a call started under an older state is
  ignored.
- The clock is injectable, so the behavior is fully unit-tested without real waiting.

---

## Testing

```bash
npm run check          # typecheck + lint (incl. ReDoS rules) + 223 tests
npm run test:coverage  # 97% statements · 91% branches · 98% lines
```

| Suite | What it proves |
|-------|----------------|
| `tests/unit/sanitizer*.test.ts` | Every format of each PII type; order; Luhn; canonicalization bypasses; ReDoS budget |
| `tests/unit/encryption.test.ts` | Round trip, unique IVs, tamper and AAD-mismatch rejection, strict key parsing |
| `tests/unit/circuit-breaker.test.ts` | Every transition, single trial, stale-result guard (fake clock) |
| `tests/unit/audit-log.test.ts` | Atomic writes, 0600, 50 concurrent appends, corrupt and unwritable files |
| `tests/integration/*.test.ts` | HTTP contract (200/400/413/500/502/503), audit trail, breaker over HTTP, **no PII in logs or errors** |
| `tests/e2e/startup.test.ts` | The real process refuses bad configuration without printing the key |

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the checks, builds the image and
smoke-tests the container.

---

## Spec-Driven Development

The project was specified before it was coded, with
[GitHub Spec Kit](https://github.com/github/spec-kit) driven from Claude Code:

| Step | Artifact |
|------|----------|
| `/speckit-constitution` | [`.specify/memory/constitution.md`](.specify/memory/constitution.md): 7 non-negotiable security principles |
| `/speckit-specify` + `/speckit-clarify` | [`spec.md`](specs/001-secure-inquiry-gateway/spec.md): user stories, 34 requirements, success criteria, developer decisions |
| `/speckit-plan` | [`plan.md`](specs/001-secure-inquiry-gateway/plan.md), [`research.md`](specs/001-secure-inquiry-gateway/research.md) (20 decisions + alternatives), [`data-model.md`](specs/001-secure-inquiry-gateway/data-model.md), [`openapi.yaml`](specs/001-secure-inquiry-gateway/contracts/openapi.yaml), [`quickstart.md`](specs/001-secure-inquiry-gateway/quickstart.md) |
| `/speckit-tasks` + `/speckit-analyze` | [`tasks.md`](specs/001-secure-inquiry-gateway/tasks.md): 55 tasks, consistency analysis applied |
| `/speckit-implement` | One commit per phase, each with tests, typecheck and lint green (`git log`) |

How the AI was orchestrated, and where it was corrected, is documented in
[docs/AI_WORKFLOW.md](docs/AI_WORKFLOW.md).

---

## Project structure

```text
src/
├── server.ts / app.ts        # entrypoint (config, startup guards) / composition root
├── config/config.ts          # env validation (zod), refuses invalid config
├── security/                 # sanitizer.ts · luhn.ts · encryption.ts
├── ai/mock-ai-client.ts      # 2 s mock AI, failure simulation, abortable
├── resilience/circuit-breaker.ts
├── audit/                    # audit-log.ts (atomic, fail closed) · serial-queue.ts
├── inquiry/                  # schema · service (pipeline) · routes
├── http/                     # request id · access log · health · error handler
├── observability/logger.ts   # JSON lines, PII-safe by construction
└── cli/decrypt-audit.ts      # auditor tool (one entry by id)
tests/  unit · integration · e2e · helpers
specs/001-secure-inquiry-gateway/   SDD artifacts
```

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `env file … .env not found` | `cp .env.example .env` and generate the key (see Quickstart) |
| Container exits, log shows `invalid_configuration` | `AUDIT_ENCRYPTION_KEY` missing or not 32 bytes of base64 |
| Log shows `audit_log_unavailable` (`EACCES`) | `./data` is not writable by uid 1000 (the container user): `sudo chown 1000:1000 data` |
| Port 3000 already in use | Set `HOST_PORT=3001` in `.env` |

## Limitations and next steps

- Single instance: a JSON file as the database and in-memory breaker state. Production would use
  a database or append-only store and shared breaker state.
- Key rotation: add a `keyId` per entry and a KMS-managed key.
- Caller authentication and rate limiting are assumed upstream (API gateway).
- More PII types (phone numbers, IBAN, names via NER) and locale-specific formats.
