---

description: "Task list for the Secure Inquiry Gateway implementation"
---

# Tasks: Secure Inquiry Gateway

**Input**: Design documents from `/specs/001-secure-inquiry-gateway/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/openapi.yaml, quickstart.md

**Tests**: REQUIRED. Constitution Principle VI (Test-First Security Logic) mandates unit tests for every
security module and integration tests for the HTTP contract. Within each phase, write the tests
first and see them fail before implementing.

**Organization**: tasks are grouped by user story. Every phase ends with `npm run check` green and
exactly one commit (Conventional Commits).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on unfinished tasks)
- **[Story]**: user story from spec.md (US1–US4)

## Path Conventions

Single project: `src/`, `tests/` at the repository root (see plan.md › Project Structure).

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: project initialization and tooling

- [X] T001 Create `package.json`: name `guardian-integration-gateway`, `"type": "module"`, `"engines": { "node": ">=24" }`, scripts `dev` (`node --watch --env-file-if-exists=.env src/server.ts`), `build` (`tsc -p tsconfig.build.json`), `start` (`node dist/server.js`), `typecheck` (`tsc --noEmit`), `lint` (`eslint .`), `test` (`vitest run`), `test:coverage` (`vitest run --coverage`), `check` (typecheck + lint + test), `audit:decrypt` (`node dist/cli/decrypt-audit.js`)
- [X] T002 Install runtime deps `express@5 zod@4 helmet@8` and dev deps `typescript@~6.0 @types/node@24 @types/express@5 vitest@5 @vitest/coverage-v8@5 supertest@7 @types/supertest eslint @eslint/js typescript-eslint@8 eslint-plugin-regexp@3` (lockfile in `package-lock.json`)
- [X] T003 [P] Create `tsconfig.json` (strict, `noUncheckedIndexedAccess`, `module`/`moduleResolution` `NodeNext`, target `ES2024`, `types: ["node"]`, `verbatimModuleSyntax`, `rewriteRelativeImportExtensions`, `erasableSyntaxOnly`, `noEmit`, includes `src` and `tests`) and `tsconfig.build.json` (extends it, `rootDir: src`, `outDir: dist`, emits, excludes tests)
- [X] T004 [P] Create `eslint.config.js`: `@eslint/js` recommended + typescript-eslint recommended + `eslint-plugin-regexp` recommended, with `regexp/no-super-linear-backtracking` and `regexp/no-super-linear-move` set to `error` and `@typescript-eslint/no-explicit-any` set to `error`; ignore `dist/`, `coverage/`, `.specify/`, `.claude/`
- [X] T005 [P] Create `vitest.config.ts`: include `tests/**/*.test.ts`, node environment, `passWithNoTests`, v8 coverage over `src/**` excluding `src/server.ts` and `src/cli/**`
- [X] T006 [P] Create `.env.example` with every variable from research.md R16 and its default, `AUDIT_ENCRYPTION_KEY=` left empty with a generation hint, plus `data/.gitkeep`

**Checkpoint**: `npm run check` passes on the empty project → commit `chore: set up TypeScript, lint, test tooling`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: security primitives every story depends on (config, logger, crypto, sanitizer)

**⚠️ CRITICAL**: no user story work starts before this phase is complete

- [X] T007 [P] Write Luhn tests in `tests/unit/luhn.test.ts` (known valid PANs: Visa 16/13/19, Mastercard, Amex 15, Discover; invalid checksum; empty and non-digit input → false)
- [X] T008 [P] Implement `isLuhnValid(digits: string): boolean` in `src/security/luhn.ts`
- [X] T009 [P] Write sanitizer tests in `tests/unit/sanitizer.test.ts`:
  - emails, including subdomains, `+` tags and trailing punctuation
  - cards with spaces, dashes and no separator; 13/15/16/19 digits
  - invalid Luhn not redacted; card followed by CVV or expiry in the same chain
  - more than 19 unseparated digits → not a card
  - SSN `XXX-XX-XXXX`, `XXX XX XXXX`, 9 digits; 10 digits → not an SSN
  - order: an email containing digits is redacted as EMAIL
  - multiple occurrences
  - full-width digits and zero-width characters
  - unchanged text when there is no PII
  - counts per type; `containsPii`
- [X] T010 [P] Write ReDoS performance tests in `tests/unit/sanitizer.redos.test.ts`: 10 kb adversarial inputs (letters without `@`, repeated `a@`, long dotted domains, digits, `1 ` and `1-` chains, dots, `@`, NFKC-expanding `ﷺ`) each sanitized in < 50 ms (SC-006)
- [X] T011 Implement `src/security/sanitizer.ts` per research.md R5–R8:
  - `canonicalize`: NFKC, then strip `\p{Cf}`
  - `EMAIL` regex `[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}`
  - card scan: `/\d+/g` groups chained by exactly one space or dash; group-aligned spans of 13–19 digits; Luhn-valid spans chosen longest first, without overlap
  - SSN regex `(?<!\d)(?:\d{3}[ -]\d{2}[ -]\d{4}|\d{9})(?!\d)`
  - exports `sanitize(text) → { redacted, counts }` and `containsPii(text)`
  - placeholders `<REDACTED: EMAIL|CREDIT_CARD|SSN>`
- [X] T012 [P] Write encryption tests in `tests/unit/encryption.test.ts`:
  - round trip; a different IV on every call
  - tampered `iv`, `authTag` or `ciphertext` is rejected
  - wrong AAD is rejected
  - `parseEncryptionKey` rejects missing, empty, non-base64, non-canonical, 16-byte and 64-byte keys, and error messages never contain the key
- [X] T013 [P] Implement `src/security/encryption.ts`: `parseEncryptionKey(value) → KeyObject` (canonical base64, exactly 32 bytes), `encrypt(plaintext, key, aad) → { iv, authTag, ciphertext }` (AES-256-GCM, 12-byte random IV, 16-byte tag, base64), `decrypt(payload, key, aad)` (validates IV/tag lengths, verifies tag)
- [X] T014 [P] Write config tests in `tests/unit/config.test.ts`: defaults; overrides; empty strings treated as unset; invalid `MOCK_AI_FAILURE_RATE` (`1.5`, `abc`); invalid `DEMO_MODE`; invalid/missing key → `ConfigError` whose issues name the variable but never include the value
- [X] T015 Implement `src/config/config.ts`: `loadConfig(env) → AppConfig` and `ConfigError` per research.md R16 (`PORT` 3000, `AUDIT_LOG_PATH` `data/audit-log.json`, `MOCK_AI_DELAY_MS` 2000 in 0–60000, `MOCK_AI_FAILURE_RATE` 0 in 0–1, `AI_TIMEOUT_MS` 5000 in 1–120000, `CIRCUIT_RESET_TIMEOUT_MS` 30000 in 1–3600000, `DEMO_MODE` `true|false`, `AUDIT_ENCRYPTION_KEY` required)
- [X] T016 [P] Implement `src/observability/logger.ts` (JSON lines with `time`, `level`, `event`; field values limited to primitives and count records; injectable sink; `createSilentLogger`) with tests in `tests/unit/logger.test.ts`

**Checkpoint**: foundation ready → `npm run check` green → commit `feat(security): add sanitizer, Luhn, AES-256-GCM, config and logger`

---

## Phase 3: User Story 1 - Ask the AI without exposing PII (Priority: P1) 🎯 MVP

**Goal**: `POST /secure-inquiry` validates input, sanitizes the message, sends only the redacted
text to the mock AI and returns `{ answer, redactedMessage }`.

**Independent Test**: send messages with each PII type; the AI spy only ever sees placeholders;
invalid input gets 400/413 without echoing values.

### Tests for User Story 1 ⚠️

- [X] T017 [P] [US1] Write mock AI tests in `tests/unit/mock-ai-client.test.ts`: answers `Generated Answer.` only after `delayMs` (fake timers); `failureRate` 1 → `AiServiceError`, 0 → success (injected `random`); `simulateFailure` → error; aborted signal rejects and clears the timer
- [X] T018 [P] [US1] Create test helpers in `tests/helpers/` (`buildTestApp` with overridable deps, capturing logger, spy AI client, temp directory factory, fake clock)
- [X] T019 [P] [US1] Write integration tests in `tests/integration/secure-inquiry.test.ts`:
  - 200 with placeholders, and the AI spy receives only redacted text
  - no-PII message passes unchanged; invalid checksum not labeled
  - 400 for missing fields, wrong types, unknown fields, blank message, malformed JSON, non-JSON content type
  - `userId` must be "1–64 chars from `[A-Za-z0-9._-]`; must contain no detectable PII" (`123456789` → 400)
  - 413 for a body > 10 kb
  - 502 `{"message":"AI service error"}` when the AI fails
  - 502 when the AI is slower than `AI_TIMEOUT_MS` (timeout counts as a failure, FR-016)
  - `X-Request-Id` on every response
- [X] T020 [P] [US1] Write privacy tests in `tests/integration/privacy.test.ts`: after requests with PII (success, malformed JSON quoting PII, 413, AI failure), no log line and no error body contains any raw PII string

### Implementation for User Story 1

- [X] T021 [P] [US1] Implement `AiClient`, `AiServiceError` and `createMockAiClient({ delayMs, failureRate, random })` in `src/ai/mock-ai-client.ts` (abortable `setTimeout` sleep, failure decided after the delay)
- [X] T022 [P] [US1] Implement the body schema in `src/inquiry/inquiry.schema.ts` with `z.strictObject`: `userId` "1–64 chars from `[A-Za-z0-9._-]`; must contain no detectable PII", `message` "non-empty and not only whitespace". The issue formatter returns `{ field, message }` and never input values or unknown key names.
- [X] T023 [P] [US1] Implement HTTP middleware:
  - `src/http/request-id.ts`: UUID v4 in `res.locals.requestId` and `X-Request-Id`
  - `src/http/access-log.ts`: `request_completed` with method, path, status, duration
  - `src/http/error-handler.ts`: body-parser errors → 400 `Invalid JSON body` or 413 `Payload Too Large`, logged as `request_rejected` with `reason` only; 404 handler; 500 fallback; never log `err.message` or `err.body`
- [X] T024 [US1] Implement `processInquiry` in `src/inquiry/inquiry.service.ts`: sanitize, then call the AI with `AbortSignal.timeout(aiTimeoutMs)` and the redacted text only. Typed results `success` and `ai_failure`. Log `inquiry_processed` with outcome and redaction counts.
- [X] T025 [US1] Implement `POST /secure-inquiry` in `src/inquiry/inquiry.routes.ts`: zod validation → 400 `{ message: "Invalid request body", errors }`, success → 200 `{ answer, redactedMessage }`, `ai_failure` → 502 `{ message: "AI service error" }`
- [X] T026 [US1] Implement `createApp(deps)` in `src/app.ts`: disable `x-powered-by`; middleware order request id → access log → helmet → `express.json({ limit: "10kb", type: "application/json" })` → routes → 404 → error handler
- [X] T027 [US1] Implement `src/server.ts`:
  - `loadConfig`; on `ConfigError`, log `invalid_configuration` and exit 1
  - wire dependencies, then `listen`
  - graceful shutdown on SIGTERM/SIGINT

**Checkpoint**: US1 works alone → `npm run check` green → commit `feat(api): add PII-safe /secure-inquiry pipeline (US1)`

---

## Phase 4: User Story 2 - Encrypted compliance audit trail (Priority: P1)

**Goal**: each validated inquiry appends an audit entry with plaintext redaction and an
AES-256-GCM-encrypted original, atomically and serialized; fail closed.

**Independent Test**: process inquiries (including 50 concurrent) and inspect
`data/audit-log.json`; decrypt an entry with the key; break the store and get 500.

### Tests for User Story 2 ⚠️

- [X] T028 [P] [US2] Write queue tests in `tests/unit/serial-queue.test.ts`: tasks run one at a time in submission order; a rejected task does not block later tasks
- [X] T029 [P] [US2] Write audit store tests in `tests/unit/audit-log.test.ts`:
  - `init` creates `[]` with mode `0600` and validates an existing file
  - append persists entries
  - 50 concurrent appends → 50 entries and valid JSON
  - no `*.tmp` files left behind
  - a corrupt file makes `init` and `append` reject
  - an unwritable directory makes `append` reject
- [X] T030 [P] [US2] Write decrypt tool tests in `tests/unit/decrypt-audit.test.ts`: finds an entry by id and returns the exact original; unknown id → error; tampered entry → error
- [X] T031 [P] [US2] Write integration tests in `tests/integration/audit-trail.test.ts`:
  - one entry per validated inquiry with `id` (equals `X-Request-Id`), `userId`, ISO `timestamp`, `outcome`, `redactedMessage`, `encryptedOriginal`
  - decrypting gives the exact original
  - plaintext fields contain no raw PII; 400/413 produce no entry
  - outcome `ai_failure` on 502
  - 50 simultaneous POSTs → exactly 50 well-formed entries (SC-004)
  - an audit failure returns 500 without the AI answer

### Implementation for User Story 2

- [X] T032 [P] [US2] Implement `SerialQueue` in `src/audit/serial-queue.ts`
- [X] T033 [US2] Implement `AuditEntry` and `FileAuditLog` in `src/audit/audit-log.ts`:
  - `outcome` `"success" | "ai_failure" | "circuit_open"`, plus `encryptedOriginal` `{ iv, authTag, ciphertext }`
  - `init()` creates the directory (0700) and the file (`[]`), validating an existing file
  - `append()` runs in the queue: read, push, write a temp file (`wx`, `0600`), `fsync`, `rename`; the temp file is removed on error
- [X] T034 [US2] Extend `processInquiry` in `src/inquiry/inquiry.service.ts`:
  - record the received timestamp; the audit entry `id` is the request id (`X-Request-Id`, FR-005)
  - encrypt the exact original with AAD = request id
  - await `auditLog.append` before returning; audit errors propagate → 500 (fail closed)
- [X] T035 [US2] Wire `FileAuditLog` in `src/server.ts` (await `init()` before `listen`; abort startup on failure) and add `auditLog` to `createApp` deps in `src/app.ts`
- [X] T036 [US2] Implement the operator tool `src/cli/decrypt-audit.ts`: `decryptAuditEntry(entries, id, key)` plus CLI `node dist/cli/decrypt-audit.js <id> [--file <path>]`, which reads the key from `AUDIT_ENCRYPTION_KEY` and prints a warning on stderr that it outputs PII

**Checkpoint**: US1 + US2 work → `npm run check` green → commit `feat(audit): add encrypted, atomic, fail-closed audit log (US2)`

---

## Phase 5: User Story 3 - Fail fast when the AI provider is degraded (Priority: P2)

**Goal**: in-house circuit breaker (3 consecutive failures → OPEN → 503 `Service Busy` +
`Retry-After` immediately; HALF_OPEN single trial after reset).

**Independent Test**: force 3 AI failures, check the 4th request returns 503 in < 50 ms without
calling the AI, then recover after the reset timeout.

### Tests for User Story 3 ⚠️

- [X] T037 [P] [US3] Write breaker tests in `tests/unit/circuit-breaker.test.ts` with a fake clock:
  - opens after 3 consecutive failures; a success resets the count
  - OPEN rejects without calling the operation, with `retryAfterMs`
  - HALF_OPEN after the reset timeout with a single trial
  - trial success → CLOSED; trial failure → OPEN with a new timer
  - concurrent calls during the trial are rejected
  - stale results from an older epoch are ignored
  - `onStateChange` events are emitted
- [X] T038 [P] [US3] Write integration tests in `tests/integration/circuit-breaker.http.test.ts`:
  - 3 failures (502), then 503 `{"message":"Service Busy"}` with `Retry-After` in < 50 ms, the AI spy is not called, and the request is audited `circuit_open`
  - after the reset, a trial success → 200 and further requests flow
  - a trial failure → 503 again
  - a success between failures keeps the breaker CLOSED
  - three AI timeouts (`AI_TIMEOUT_MS` < AI delay) also open the breaker (FR-016)

### Implementation for User Story 3

- [X] T039 [US3] Implement `CircuitBreaker` and `CircuitOpenError` in `src/resilience/circuit-breaker.ts`:
  - states `CLOSED` / `OPEN` / `HALF_OPEN`, lazy OPEN → HALF_OPEN
  - injectable `now`, single trial flag, epoch guard
  - `retryAfterMs` = remaining OPEN time, or 1000 while a trial runs
- [X] T040 [US3] Route AI calls through the breaker in `src/inquiry/inquiry.service.ts` (`CircuitOpenError` → outcome `circuit_open` with `retryAfterSeconds = max(1, ceil(ms/1000))`, still audited). In `src/inquiry/inquiry.routes.ts`, map it to 503 `{ message: "Service Busy" }` with a `Retry-After` header.
- [X] T041 [US3] Wire the breaker in `src/server.ts` (`failureThreshold: 3`, `resetTimeoutMs` from config, `circuit_state_change` log) and add `breaker` to `createApp` deps

**Checkpoint**: US1–US3 work → `npm run check` green → commit `feat(resilience): add in-house circuit breaker with fast 503 (US3)`

---

## Phase 6: User Story 4 - Operate and demonstrate the service safely (Priority: P3)

**Goal**: health endpoint, demo-only failure switch, configurable failure rate, refusal to start
with invalid configuration.

**Independent Test**: `/health` answers 200 with the breaker state; the `x-simulate-failure` header
only works with `DEMO_MODE=true`; invalid keys stop the process with exit code 1.

### Tests for User Story 4 ⚠️

- [X] T042 [P] [US4] Write integration tests in `tests/integration/operations.test.ts`:
  - `/health` → 200 `{ status: "ok", circuitBreaker }`
  - header ignored when demo mode is off; honored when on (→ 502)
  - `MOCK_AI_FAILURE_RATE=1` → 502
- [X] T043 [P] [US4] Write e2e startup tests in `tests/e2e/startup.test.ts`, spawning `node src/server.ts`:
  - missing, short or non-base64 key and an out-of-range rate → exit 1 with `invalid_configuration`, and the output never contains the key value
  - valid config → `server_started`, then SIGTERM → exit 0

### Implementation for User Story 4

- [X] T044 [P] [US4] Implement `GET /health` in `src/http/health.routes.ts` and mount it in `src/app.ts`
- [X] T045 [US4] Gate failure simulation in `src/inquiry/inquiry.routes.ts`: `simulateFailure = config.demoMode && header("x-simulate-failure") === "true"`, passed through `processInquiry` to the AI client

**Checkpoint**: all stories work → `npm run check` green → commit `feat(ops): add health endpoint, demo failure switch, startup guards (US4)`

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: deployment, CI, documentation, end-to-end validation

- [X] T046 [P] Create a multi-stage `Dockerfile` (`node:24-alpine`):
  - `npm ci --ignore-scripts`; build stage runs `tsc`; production dependencies only in the final image
  - `USER node`, `/app/data` owned by node
  - `HEALTHCHECK` using Node `fetch` against `/health`
- [X] T047 [P] Create `.dockerignore` (node_modules, dist, coverage, data, .env, .git, specs, tests, docs)
- [X] T048 [P] Create `docker-compose.yml`:
  - `env_file: .env`, `PORT` forced to 3000, port `${HOST_PORT:-3000}:3000`
  - `./data:/app/data`, `read_only: true`, tmpfs `/tmp`
  - `cap_drop: [ALL]`, `no-new-privileges`, `init: true`, `restart: unless-stopped`
- [X] T049 [P] Create `.github/workflows/ci.yml` (Node 24: `npm ci`, `npm run check`, `npm run build`, `docker build`)
- [X] T050 [P] Write `README.md`: overview, architecture diagram, quickstart (Docker and Node), API, configuration table, security design, testing, SDD artifacts map, troubleshooting (bind mount uid)
- [X] T051 [P] Write `docs/AI_WORKFLOW.md`: how AI was orchestrated (Spec Kit flow, prompts, decisions taken by the developer, issues found and verified, guardrails)
- [X] T052 Build and run the container, then execute quickstart.md scenarios 1–13 against it, fixing any gap found
- [X] T053 Run `npm run test:coverage` and a final `npm run check`

**Checkpoint**: commit(s) `build(docker): …`, `ci: …`, `docs: …`

---

## Phase 8: Demo Recording Support (requested for the end)

- [X] T054 [P] Create `scripts/demo.sh`: guided walkthrough with pauses (health, redaction, audit log, decrypt, validation, breaker open/fast 503/recovery, tests)
- [ ] T055 Record the walkthrough with `scripts/demo.sh --fresh` and add it as `docs/demo.mp4` (< 100 MB)

**Checkpoint**: commits `docs(demo): add guided walkthrough script` and `docs: add demo video`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: none
- **Foundational (Phase 2)**: needs Setup; BLOCKS all stories
- **US1 (Phase 3)**: needs Foundational. The MVP.
- **US2 (Phase 4)**: needs Foundational; extends the US1 pipeline (`inquiry.service.ts`), so it
  runs after US1
- **US3 (Phase 5)**: needs Foundational; wraps the AI call of US1 and emits `circuit_open` audits
  (US2)
- **US4 (Phase 6)**: needs US1 (routes, server); independent of US2/US3 apart from reporting the
  breaker state in `/health`
- **Polish (Phase 7)**: needs all stories
- **Demo (Phase 8)**: needs Polish (container running)

### Within Each Phase

- Tests first, and see them fail (red) → implementation (green) → `npm run check` → commit
- Primitives (schema, client, store) before services, services before routes, routes before wiring

### Parallel Opportunities

- Phase 1: T003–T006
- Phase 2: T007/T009/T010/T012/T014 (tests) and T008/T013/T016 (independent modules)
- Phase 3: T017–T020 (tests), T021–T023 (independent modules)
- Phase 4: T028–T031 (tests), T032
- Phase 7: T046–T051

---

## Parallel Example: User Story 1

```bash
# Tests for US1 together:
Task: "Mock AI tests in tests/unit/mock-ai-client.test.ts"
Task: "Integration tests in tests/integration/secure-inquiry.test.ts"
Task: "Privacy tests in tests/integration/privacy.test.ts"

# Independent modules for US1 together:
Task: "Mock AI client in src/ai/mock-ai-client.ts"
Task: "Body schema in src/inquiry/inquiry.schema.ts"
Task: "HTTP middleware in src/http/*.ts"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 Setup → Phase 2 Foundational
2. Phase 3 (US1) → **STOP and VALIDATE**: PII never reaches the AI
3. Demo-able MVP: PII-safe AI proxy

### Incremental Delivery

1. + US2: audit trail (compliance)
2. + US3: circuit breaker (resilience)
3. + US4: operations and demo switches
4. Polish: Docker, CI, docs, quickstart validation; then demo script

---

## Notes

- [P] = different files, no dependencies; [USx] = traceability to spec.md
- Mark a task `[X]` as soon as it is done
- One commit per phase, only with `npm run check` green
- Never log, echo or persist the original message in plaintext (Constitution I)
