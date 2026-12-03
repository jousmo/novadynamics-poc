# Guardian Integration Gateway Constitution

## Core Principles

### I. Raw PII Never Leaves the Trust Boundary (NON-NEGOTIABLE)

- Only the sanitized (redacted) message MAY be sent to any external AI or third-party service.
- The original message MUST NOT appear in stdout/stderr, error messages, HTTP responses, metrics
  or any plaintext store. This includes framework errors that embed request bodies (for example
  JSON parse errors, whose messages quote the raw input).
- The original message MAY be persisted only inside the audit log, and only encrypted
  (Principle IV).
- Identifiers stored in plaintext (for example `userId`) MUST NOT contain detectable PII.

Rationale: the gateway exists to stop sensitive data from reaching an external AI provider. A
single leak path (a log line, an echoed error) defeats the product.

### II. Fail Closed

- If a security control cannot complete (audit write, encryption, configuration validation), the
  operation MUST fail instead of continuing in a degraded, unaudited state.
- A request whose audit entry cannot be persisted MUST return HTTP 500, even when the AI call
  succeeded; the AI answer is discarded.
- The service MUST refuse to start when required secrets are missing or invalid.

Rationale: a compliance gateway that silently skips auditing is worse than one that is down.

### III. Untrusted Input Is Validated, Bounded and Canonicalized

- Every request body MUST be validated against an explicit schema (zod). Unknown fields are
  rejected and invalid input returns HTTP 400.
- JSON bodies MUST be capped at 10 kb.
- Text MUST be canonicalized (Unicode NFKC, invisible format characters removed) before PII
  detection, so look-alike characters cannot bypass redaction.
- Regular expressions MUST be ReDoS-safe: no nested quantifiers and bounded repetition wherever
  adjacent patterns overlap. This is enforced by lint (`eslint-plugin-regexp`) and by adversarial
  performance tests.

Rationale: input handling is the attack surface. Bounded, canonical input keeps detection
reliable and CPU usage predictable.

### IV. Cryptographic Hygiene

- Stored data that contains the original message MUST use AES-256-GCM with a unique random
  96-bit IV per record, and the authentication tag MUST be verified on decryption.
- Ciphertext MUST be bound to its audit record through additional authenticated data (AAD).
- Keys MUST come from the environment (`AUDIT_ENCRYPTION_KEY`, 32 bytes, base64), MUST be
  validated at startup and MUST NOT be logged, committed or returned by any API.
- Only the Node.js built-in `crypto` module MAY be used; no custom cryptographic primitives.

Rationale: authenticated encryption with standard primitives is the minimum bar for storing PII.

### V. Resilience by Design

- Calls to the external AI MUST go through an in-house circuit breaker (CLOSED, OPEN,
  HALF_OPEN). No third-party breaker library.
- While OPEN, requests MUST be rejected immediately (never waiting on the upstream) with HTTP 503
  and a `Retry-After` header.
- Upstream calls MUST have a timeout, and timeouts count as failures.
- Time-dependent logic MUST use an injectable clock so it is deterministic under test.

Rationale: failing fast protects both the caller and the degraded dependency.

### VI. Test-First Security Logic

- Security-relevant modules (sanitizer, Luhn, encryption, circuit breaker, audit store) MUST be
  pure or dependency-injected and covered by unit tests, including adversarial cases.
- The HTTP contract MUST be covered by integration tests, including negative paths (400, 413,
  500, 502, 503) and "no PII in logs" assertions.
- Each implementation phase MUST end with tests, type checks and lint passing before it is
  committed.

Rationale: security properties are claims; tests are the evidence.

### VII. Simplicity and Explicit Dependencies

- Prefer the Node.js standard library. Every runtime dependency MUST be justified in the
  feature's `research.md`.
- Modules stay small and single-purpose; wiring happens in one composition root (`createApp`).
- TypeScript `strict` mode is mandatory and `any` is not allowed in production code.

Rationale: less code and fewer dependencies mean a smaller attack surface and an easier review.

## Security Requirements

- Secrets live only in environment variables or an uncommitted `.env`; `.env.example` contains
  no real values.
- The container runs as a non-root user with a read-only root filesystem; only the audit data
  directory is writable.
- Audit files are created with owner-only permissions (0600) and written atomically
  (temp file + rename) through a single serialized writer.
- Every response carries a server-generated `X-Request-Id`; client-supplied identifiers are never
  trusted for correlation.
- Demo and test switches (for example the `x-simulate-failure` header) MUST stay disabled unless
  `DEMO_MODE=true`.

## Development Workflow & Quality Gates

- Spec-Driven Development with GitHub Spec Kit: constitution → specify → clarify → plan → tasks →
  analyze → implement. Feature artifacts live in `specs/<NNN-feature>/`.
- AI agents (Claude Code) implement tasks phase by phase; the developer reviews every phase and
  owns every decision recorded in the spec's Clarifications section.
- Quality gate per phase: `npm run check` (typecheck + lint + tests) is green, then one commit
  with a clear Conventional Commits message.
- AI-assisted commits carry a `Co-Authored-By` trailer for transparency.

## Governance

- This constitution supersedes ad-hoc practices. Every plan MUST include a Constitution Check,
  and any violation MUST be justified in the plan's Complexity Tracking table.
- Amendments require a change to this file that bumps the version (semantic versioning: MAJOR
  for removed or redefined principles, MINOR for new principles or sections, PATCH for
  clarifications) and notes the affected specs.
- Reviews verify compliance with Principles I–VII before merge.

**Version**: 1.0.0 | **Ratified**: 2026-12-03 | **Last Amended**: 2026-12-03
