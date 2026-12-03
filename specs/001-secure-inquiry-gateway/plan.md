# Implementation Plan: Secure Inquiry Gateway

**Branch**: `001-secure-inquiry-gateway` | **Date**: 2026-12-03 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-secure-inquiry-gateway/spec.md`

## Summary

An Express 5 service exposing `POST /secure-inquiry` and `GET /health`. Every validated inquiry
runs through a pipeline:

1. A pure sanitizer canonicalizes the text, then redacts emails, Luhn-valid card numbers and SSNs,
   in that order.
2. A mock AI client receives only the redacted text, through an in-house circuit breaker
   (3 consecutive failures → OPEN, reset timeout → HALF_OPEN single trial) and a per-call timeout.
3. A fail-closed audit store appends the redacted plaintext and the AES-256-GCM-encrypted
   original to `data/audit-log.json` through a serialized, atomic (temp + rename) writer.

The service ships as a hardened container (non-root, read-only rootfs) with compose, CI, and an
offline decrypt tool for auditors. Design decisions and rejected alternatives are in
[research.md](./research.md).

## Technical Context

**Language/Version**: TypeScript 6.0 (`strict`) on Node.js 24 LTS, ESM (`NodeNext`). Source imports
use `.ts` specifiers with `rewriteRelativeImportExtensions`, so Node 24 runs `src/` natively in
development and `tsc` emits `dist/` for production.

**Primary Dependencies**: express 5, zod 4, helmet 8. Dev: typescript ~6.0, vitest 5, supertest 7,
eslint 9/10 + typescript-eslint 8 + eslint-plugin-regexp 3.

**Storage**: JSON file `data/audit-log.json` (mock database), written atomically.

**Testing**: vitest. Unit tests per security module, integration tests through supertest, an
end-to-end startup test that spawns Node with invalid configuration.

**Target Platform**: Linux container (`node:24-alpine`); any host with Node.js 24.

**Project Type**: web-service (single project).

**Performance Goals**: "Service Busy" while OPEN in < 50 ms end to end; sanitizing a 10 kb
adversarial input in < 50 ms; mock AI latency is 2 s by design.

**Constraints**: 10 kb request bodies; no PII in logs or error responses; one audit writer; no
third-party circuit breaker; ReDoS-safe patterns; non-root, read-only container.

**Scale/Scope**: single instance, demo-scale traffic. The audit file is rewritten on every append
(O(n)), acceptable for a mock database and documented in research.md (R11).

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | How the design complies | Status |
|-----------|-------------------------|--------|
| I. Raw PII never leaves the trust boundary | AI client only receives `sanitize(message).redacted`; the logger only accepts primitive fields and redaction counts; the error handler never logs or echoes body-parser messages (they quote raw input); `userId` is rejected when it contains PII | PASS |
| II. Fail closed | The audit append is awaited before responding; any audit error returns 500 and drops the AI answer; config/key validation and audit store initialization abort startup | PASS |
| III. Validated, bounded, canonical input | zod `strictObject`; 10 kb `express.json` limit; NFKC + `\p{Cf}` removal; bounded regexes; `regexp/no-super-linear-backtracking` and `regexp/no-super-linear-move` as lint errors; adversarial performance tests | PASS |
| IV. Cryptographic hygiene | `node:crypto` AES-256-GCM, random 12-byte IV, 16-byte tag, AAD = entry id, key held as `KeyObject`, strict canonical base64 → exactly 32 bytes | PASS |
| V. Resilience by design | In-house `CircuitBreaker` with injectable clock and epoch guard; `AbortSignal.timeout(AI_TIMEOUT_MS)` per AI call; 503 + `Retry-After` while OPEN | PASS |
| VI. Test-first security logic | Unit tests for sanitizer, Luhn, encryption, breaker, queue, audit store, config, mock AI; integration tests for 200/400/413/500/502/503 and "no PII in logs"; `npm run check` gates every phase | PASS |
| VII. Simplicity & explicit dependencies | Three runtime dependencies (express, zod, helmet), each justified in research.md; one composition root (`createApp`) | PASS |

**Post-design re-check (after Phase 1)**: PASS. No violations; Complexity Tracking stays empty.

## Project Structure

### Documentation (this feature)

```text
specs/001-secure-inquiry-gateway/
├── plan.md              # This file (/speckit-plan output)
├── research.md          # Phase 0: decisions, rationale, alternatives
├── data-model.md        # Phase 1: entities, validation, state machine
├── quickstart.md        # Phase 1: runnable validation scenarios
├── contracts/
│   └── openapi.yaml     # Phase 1: HTTP contract
├── checklists/
│   └── requirements.md  # Spec quality checklist (/speckit-specify)
└── tasks.md             # Phase 2 (/speckit-tasks)
```

### Source Code (repository root)

```text
src/
├── server.ts                  # Entrypoint: config → audit init → app → listen → graceful shutdown
├── app.ts                     # createApp(deps): composition root, middleware order, routes
├── config/
│   └── config.ts              # loadConfig(env) with zod; ConfigError (never prints values)
├── security/
│   ├── sanitizer.ts           # Pure: canonicalize → emails → cards → SSNs; counts per type
│   ├── luhn.ts                # Luhn checksum
│   └── encryption.ts          # parseEncryptionKey, encrypt, decrypt (AES-256-GCM + AAD)
├── ai/
│   └── mock-ai-client.ts      # AiClient interface, mock with delay/failure rate/abort
├── resilience/
│   └── circuit-breaker.ts     # CLOSED/OPEN/HALF_OPEN, CircuitOpenError
├── audit/
│   ├── serial-queue.ts        # Promise-chain queue (one task at a time)
│   └── audit-log.ts           # FileAuditLog: init, append (atomic temp + rename)
├── inquiry/
│   ├── inquiry.schema.ts      # zod body schema (userId rules, message rules)
│   ├── inquiry.service.ts     # Pipeline orchestration → typed result per outcome
│   └── inquiry.routes.ts      # POST /secure-inquiry → HTTP mapping
├── http/
│   ├── request-id.ts          # Server-generated X-Request-Id
│   ├── access-log.ts          # request_completed log line (method, path, status, duration)
│   ├── health.routes.ts       # GET /health
│   └── error-handler.ts       # 400/413 for body errors without content, 404, 500 fallback
├── observability/
│   └── logger.ts              # JSON-lines logger with primitive-only fields
└── cli/
    └── decrypt-audit.ts       # Operator tool: decrypt one audit entry by id

tests/
├── helpers/                   # Test app builder, capturing logger, temp dirs, fake clock
├── unit/                      # One file per module (+ sanitizer ReDoS performance suite)
├── integration/               # HTTP contract, circuit breaker over HTTP, privacy of logs
└── e2e/                       # Process startup refuses invalid configuration

Dockerfile                     # Multi-stage, non-root, HEALTHCHECK
docker-compose.yml             # Read-only rootfs, ./data bind mount, env_file
.github/workflows/ci.yml       # check + build + docker build
scripts/                       # Demo helpers (added at the end)
data/.gitkeep                  # Audit data directory (contents gitignored)
```

**Structure Decision**: single project (one deployable service). Modules are grouped by
responsibility (security, ai, resilience, audit, inquiry, http, observability) so each
security-relevant unit can be tested in isolation and wired once in `createApp`.

## Complexity Tracking

No constitution violations to justify.
