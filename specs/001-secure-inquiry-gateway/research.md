# Research & Decisions: Secure Inquiry Gateway

**Feature**: `001-secure-inquiry-gateway` | **Date**: 2026-12-03 | **Plan**: [plan.md](./plan.md)

No `NEEDS CLARIFICATION` items remained in the Technical Context. This document records the
decisions behind it. Each entry has a decision, the rationale, and the alternatives considered.

## R1. Runtime and language

- **Decision**: Node.js 24 LTS with TypeScript ~6.0 in `strict` mode, ESM (`NodeNext`).
- **Rationale**: Node 24 is the installed LTS. TypeScript 7.0 (native port) is the npm `latest`
  but typescript-eslint 8 supports `typescript >=4.8.4 <6.1.0`, so 6.0 keeps type-aware tooling
  working. Strict typing matters most in security code (outcome unions, nullable parsing).
- **Alternatives**: TypeScript 7.0 (rejected: lint toolchain incompatible today); plain JavaScript
  (rejected: weaker guarantees for security logic).

## R2. HTTP framework

- **Decision**: Express 5.
- **Rationale**: allowed by the brief; Express 5 forwards rejected promises from async handlers to
  the error handler; `express.json({ limit: '10kb' })` gives the size limit and typed body errors.
- **Alternatives**: Fastify (faster, but not what the brief names); bare `node:http` (more code to
  review).

## R3. Validation

- **Decision**: zod 4 for both the request body (`z.strictObject`) and the environment.
- **Rationale**: declarative, typed schemas; custom messages that never contain input values;
  unknown fields rejected (mass-assignment protection).
- **Alternatives**: hand-written checks (error-prone); ajv + JSON Schema (more ceremony for two
  schemas).

## R4. Security headers

- **Decision**: helmet with defaults, plus `x-powered-by` disabled.
- **Rationale**: one line for `X-Content-Type-Options: nosniff`, frame and referrer policies.
- **Alternatives**: setting headers manually (easy to miss one).

## R5. Canonicalization before detection

- **Decision**: `text.normalize('NFKC')`, then remove invisible format characters (`\p{Cf}`: zero
  width space/joiners, BOM, soft hyphen, bidi controls).
- **Rationale**: full-width digits (`４１１１…`) or a zero-width space inside a card number would
  otherwise bypass every pattern. NFKC also maps no-break spaces to regular spaces.
- **Trade-off**: the text sent to the AI loses compatibility forms (for example `①` → `1`) and
  emoji ZWJ sequences split into separate emoji. The exact original is preserved, encrypted, in the
  audit log.

## R6. Email detection

- **Decision**: `/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}/g`.
- **Rationale**: RFC 5321 length limits (local part 64, domain 253, label 63) make every quantifier
  bounded. There are no nested quantifiers, and backtracking per candidate is bounded by constants,
  so total work is linear in input length.
- **Alternatives**: the full RFC 5322 grammar as a regex (huge and historically ReDoS-prone); a
  validation library (a dependency for one pattern).

## R7. Credit card detection

- **Decision**: no backtracking regex at all. Collect digit groups with `/\d+/g`, chain groups
  separated by exactly one space or dash, then evaluate spans aligned to group boundaries that hold
  13–19 digits and pass Luhn. Select spans longest first (leftmost on ties) without overlap, so a
  preceding number can never steal the start of a real card (`Order 14 4111 1111 1111 1111`).
- **Rationale**: linear time. Handles a card followed by an expiry date or CVV in the same chain
  (`4111 1111 1111 1111 123` redacts the 16-digit card). Never matches inside a longer unseparated
  digit run ("not part of a longer number"). Luhn keeps false positives low.
- **Alternatives**: `\b(?:\d[ -]?){13,19}\b` (nested quantifier; greedy capture of
  `card + CVV` fails Luhn and leaks the card).

## R8. SSN detection

- **Decision**: `/(?<!\d)(?:\d{3}[ -]\d{2}[ -]\d{4}|\d{9})(?!\d)/g`, applied after card redaction.
- **Rationale**: fixed-width alternatives, so there are no quantifier interactions. The lookarounds
  implement "not part of a longer number". Mixed separators are accepted because the brief favors
  recall: over-redaction is safe, a miss is a leak.
- **Not done**: SSA area/group validation (000, 666, 9xx). It would miss fake or test SSNs and the
  brief says any 9 digits.

## R9. ReDoS assurance

- **Decision**: `eslint-plugin-regexp` with `regexp/no-super-linear-backtracking` and
  `regexp/no-super-linear-move` as errors, plus a performance suite feeding 10 kb adversarial
  inputs (long runs of letters, `@`, digits, separators, NFKC-expanding characters) and asserting
  < 50 ms.
- **Rationale**: "no nested quantifiers" alone does not guarantee linear time (adjacent overlapping
  quantifiers backtrack polynomially). Static analysis plus measured tests is evidence, not hope.

## R10. Encryption of the original message

- **Decision**: AES-256-GCM via `node:crypto`. A random 96-bit IV per entry, a 128-bit auth tag, and
  AAD set to the audit entry id. Fields are stored as base64 `{ iv, authTag, ciphertext }`. The key
  is held as a `KeyObject` and must be canonical base64 that decodes to exactly 32 bytes.
- **Rationale**: authenticated encryption detects tampering. Binding the ciphertext to its entry id
  stops ciphertexts being swapped between entries. A 96-bit random IV is the NIST SP 800-38D
  recommendation and is safe far beyond this volume (about 2^32 messages per key).
- **Alternatives**: AES-CBC + HMAC (more moving parts); libsodium (extra native dependency).
- **Out of scope**: key rotation and versioning (a `keyId` field would be the next step).

## R11. Audit store

- **Decision**: `data/audit-log.json` holds a JSON array. Each append runs inside a single
  promise-chain queue: read, push, write to a temp file in the same directory (`wx`, mode `0600`),
  `fsync`, then `rename` over the target. The temp file is removed on failure. `init()` creates the
  directory and file and validates an existing file at startup.
- **Rationale**: rename is atomic on POSIX, so readers see the old or new file, never a torn one.
  The queue serializes writers inside the process. Re-reading per append avoids in-memory drift.
- **Trade-off**: O(n) rewrite per append. Fine for a mock DB. Production would use an append-only
  store or a database.
- **Alternatives**: JSON Lines with `appendFile` (not "a JSON file", partial-line risk on crash);
  file locks across processes (single instance only, out of scope).

## R12. Circuit breaker

- **Decision**: a small class with states CLOSED, OPEN and HALF_OPEN:
  - The OPEN → HALF_OPEN transition is lazy, evaluated on access, so no background timers are needed.
  - Time comes from an injectable `now()`.
  - A single trial flag limits HALF_OPEN to one call.
  - An epoch counter, incremented on every transition, makes results of calls started under an
    older state count for nothing (FR-023).
  - `Retry-After` is the remaining OPEN time rounded up to seconds (minimum 1), or 1 s while a
    trial is running.
- **Rationale**: deterministic and unit-testable without fake timers; meets FR-018–FR-023.
- **Alternatives**: opossum or cockatiel (forbidden by the brief); timer-driven transitions (harder
  to test, needs cleanup).

## R13. Mock AI and timeout

- **Decision**: `generateAnswer(prompt, { signal, simulateFailure })` awaits an abortable
  `setTimeout` sleep (`MOCK_AI_DELAY_MS`, default 2000). It then fails if `simulateFailure` is set
  or `random() < MOCK_AI_FAILURE_RATE`; otherwise it returns `Generated Answer.`. The service wraps
  each call with `AbortSignal.timeout(AI_TIMEOUT_MS)` (default 5000).
- **Rationale**: failing after the delay mimics a slow, failing upstream, which makes the
  breaker's benefit visible: 2 s per failure versus an immediate 503. `random` is injectable so
  tests are deterministic.

## R14. Logging and privacy

- **Decision**: JSON lines on stdout. Field values are restricted to primitives and redaction counts.
  Events: `server_started`, `request_completed`, `inquiry_processed`, `request_rejected`,
  `circuit_state_change`, `unhandled_error`, `invalid_configuration`.
- **Rationale**: V8 `JSON.parse` error messages quote the raw input (for example
  `Unexpected token … "{"message": "my card 4111…" is not valid JSON`). body-parser errors also
  carry the raw body in `err.body`. Neither is ever logged or returned. Tests assert that PII never
  reaches the log sink.

## R15. Request correlation

- **Decision**: a server-generated UUID v4 per request, returned as `X-Request-Id` and reused as the
  audit entry id. Client-supplied ids are ignored.
- **Rationale**: lets an auditor jump from a response to its audit entry without trusting
  caller-controlled values (log injection, collisions).

## R16. Configuration

- **Decision**: zod over `process.env`. Empty strings count as unset. Errors list the variable and
  the rule, never the value. `.env` is gitignored. `.env.example` ships with an empty key, so a
  copied example refuses to start until a key is generated.

| Variable | Default | Rule |
|----------|---------|------|
| `AUDIT_ENCRYPTION_KEY` | (required) | canonical base64, exactly 32 bytes |
| `PORT` | 3000 | integer 1–65535 |
| `AUDIT_LOG_PATH` | `data/audit-log.json` | non-empty path |
| `MOCK_AI_DELAY_MS` | 2000 | integer 0–60000 |
| `MOCK_AI_FAILURE_RATE` | 0 | number 0–1 |
| `AI_TIMEOUT_MS` | 5000 | integer 1–120000 |
| `CIRCUIT_RESET_TIMEOUT_MS` | 30000 | integer 1–3600000 |
| `DEMO_MODE` | `false` | `true` or `false` |

## R17. Container

- **Decision**: a multi-stage Dockerfile:
  - `npm ci --ignore-scripts`, with production dependencies only in the final image.
  - Base image `node:24-alpine`, running as the `node` user.
  - `HEALTHCHECK` through Node's built-in `fetch` (alpine has no curl).

  Compose adds:
  - a read-only root filesystem, a tmpfs at `/tmp`, `cap_drop: [ALL]` and `no-new-privileges`;
  - `init: true`;
  - a bind mount of `./data` so the audit log is visible on the host for the demo.
- **Trade-off**: the bind mount assumes host uid 1000 (default on WSL/Ubuntu). Other hosts may need
  `chown 1000:1000 data`, which is documented in the README.

## R18. Health semantics

- **Decision**: `/health` is a liveness probe. It returns 200 with the breaker state even when the
  breaker is OPEN.
- **Rationale**: a degraded upstream must not make the orchestrator restart a healthy gateway.

## R19. Development runtime

- **Decision**: Node 24 runs `src/*.ts` directly (type stripping). Imports use `.ts` specifiers,
  `rewriteRelativeImportExtensions` rewrites them on build, and `erasableSyntaxOnly` blocks
  non-erasable syntax.
- **Rationale**: no tsx/ts-node dependency; `tsc` is used only for type checking and the
  production build.

## R20. Continuous integration

- **Decision**: a GitHub Actions workflow runs `npm ci` → `npm run check` (typecheck, lint, tests)
  → `npm run build` → `docker build`.

## Runtime dependency justification (Constitution VII)

| Dependency | Why it is needed | Standard-library alternative rejected because |
|------------|------------------|-----------------------------------------------|
| express | HTTP routing, JSON body limit, error pipeline (named in the brief) | `node:http` needs hand-written body limits and parsing |
| zod | Typed, declarative validation for body and environment | Manual checks are verbose and easy to get wrong |
| helmet | Secure default HTTP headers | Manual headers drift and are easy to forget |
