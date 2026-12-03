# Feature Specification: Secure Inquiry Gateway

**Feature Branch**: `001-secure-inquiry-gateway`

**Created**: 2026-12-03

**Status**: Draft

**Input**: User description: "Build 'The Guardian Integration Gateway', a secure middleware service.
`POST /secure-inquiry` accepts `{ userId, message }`, validates it (400 on invalid input, 10 kb body
limit) and runs a pipeline: (1) sanitize the message, replacing emails, credit cards (13–19
digits, optional spaces/dashes, Luhn-validated) and SSNs (`XXX-XX-XXXX`, `XXX XX XXXX` or exactly
9 digits not part of a longer number) with `<REDACTED: TYPE>`, in that order, with ReDoS-safe
patterns; (2) call a mock external AI that waits 2 seconds and returns 'Generated Answer.',
sending it only the redacted message, with configurable failure simulation (failure rate,
delay, and an `x-simulate-failure` header honored only in demo mode); (3) append an audit
entry (id, userId, timestamp, outcome, redacted plaintext, AES-256-GCM encrypted original with
a key validated at startup) to a JSON file, atomically and serialized, failing closed. A
self-built circuit breaker opens after 3 consecutive AI failures, answers 503 'Service Busy'
immediately with Retry-After while open, and allows one trial call after a reset timeout. Add a
health endpoint, Docker deployment and a recorded local demo."

## Clarifications

### Session 2026-12-03

- Q: Which HTTP status and message should an AI failure return while the breaker is still
  closed? → A: HTTP 502 Bad Gateway with `{"message": "AI service error"}`.
- Q: Should `userId` be free text, or an opaque id that is rejected when it contains personal
  data? → A: Opaque id: 1–64 characters from `[A-Za-z0-9._-]`, rejected with HTTP 400 when it
  contains detectable personal data (it is stored in plaintext).
- Q: Should requests rejected by validation (400/413) produce audit entries? → A: No. Only
  inquiries that pass validation enter the pipeline and are audited (`success`, `ai_failure`,
  `circuit_open`); rejected requests are logged without content.
- Q: What does a successful response contain? → A: HTTP 200 with
  `{"answer": "Generated Answer.", "redactedMessage": "<sanitized message>"}`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Ask the AI without exposing PII (Priority: P1)

A client application sends an end user's question to the gateway. The question may contain
personal data (an email address, a credit card number, a Social Security Number). The gateway
removes that data before the question is forwarded to the external AI provider and returns the
AI's answer to the client.

**Why this priority**: preventing personal data from reaching a third-party AI is the reason the
gateway exists. Without it nothing else matters.

**Independent Test**: submit messages containing each kind of personal data and verify that the
AI provider only ever received placeholders, while the client still receives an answer.

**Acceptance Scenarios**:

1. **Given** a message containing an email address, a valid credit card number and an SSN,
   **When** the client submits the inquiry, **Then** the AI provider receives the message with
   `<REDACTED: EMAIL>`, `<REDACTED: CREDIT_CARD>` and `<REDACTED: SSN>` in place of each value,
   and the client receives HTTP 200 with the generated answer and the redacted message.
2. **Given** a message without personal data, **When** the client submits it, **Then** the AI
   provider receives the message unchanged (apart from the canonicalization in FR-007) and the
   client receives the generated answer.
3. **Given** a 16-digit number whose checksum is not valid for a payment card, **When** it is
   submitted, **Then** it is not labeled as a credit card.
4. **Given** an invalid request (missing or non-text fields, unknown fields, empty message,
   malformed JSON), **When** it is submitted, **Then** the client receives a "bad request" answer
   that does not echo the submitted values, and nothing is forwarded to the AI provider.
5. **Given** a request body larger than 10 kb, **When** it is submitted, **Then** it is rejected
   as too large and nothing is forwarded to the AI provider.

---

### User Story 2 - Encrypted compliance audit trail (Priority: P1)

A compliance officer needs a record of every processed inquiry: who asked, when, what happened,
and what was sent to the AI. The redacted text is readable for day-to-day review; the original
message is kept only in encrypted form and can be recovered solely by someone holding the key.

**Why this priority**: auditability is a regulatory requirement for handling personal data and is
explicitly part of the processing pipeline.

**Independent Test**: process inquiries, then inspect the audit store: entries are complete, the
original message is unreadable without the key, and it is exactly recoverable with it.

**Acceptance Scenarios**:

1. **Given** a processed inquiry, **When** processing completes, **Then** exactly one audit entry
   exists with a unique id, the userId, a timestamp, the outcome, the redacted message in
   plaintext and the original message only in encrypted form.
2. **Given** 50 inquiries submitted at the same time, **When** all complete, **Then** the audit
   store contains 50 well-formed entries and is still readable.
3. **Given** the audit store cannot be written, **When** an inquiry is processed, **Then** the
   client receives a server error and the AI answer is not returned (fail closed).
4. **Given** an authorized operator holding the key, **When** they decrypt an entry, **Then** they
   obtain exactly the original message; **and given** any encrypted field was tampered with,
   **Then** decryption is refused.
5. **Given** any processed or rejected request, **When** operators read the service logs, **Then**
   the original message never appears in them.

---

### User Story 3 - Fail fast when the AI provider is degraded (Priority: P2)

When the external AI provider keeps failing, callers should not wait for every doomed attempt.
After repeated failures the gateway stops calling the provider for a while, answers immediately
that the service is busy, and later probes the provider carefully before resuming normal traffic.

**Why this priority**: it protects user experience and the degraded provider, but the gateway is
still valuable without it (P1 stories work on their own).

**Independent Test**: force AI failures and observe that, after the third consecutive failure,
answers become immediate "Service Busy" responses, and that the service recovers on its own
after the reset period.

**Acceptance Scenarios**:

1. **Given** three consecutive AI failures, **When** the next inquiry arrives, **Then** the client
   immediately receives HTTP 503 with `{"message": "Service Busy"}` and a `Retry-After` header,
   the AI provider is not called, and the inquiry is audited with outcome `circuit_open`.
2. **Given** the breaker is open and the reset period has elapsed, **When** an inquiry arrives,
   **Then** exactly one trial call reaches the AI provider; on success normal traffic resumes, on
   failure the breaker opens again for another full reset period.
3. **Given** two failures followed by a success, **When** another failure occurs, **Then** the
   breaker stays closed (any success resets the failure count).
4. **Given** the trial call is still in progress, **When** other inquiries arrive, **Then** they
   are answered immediately with "Service Busy".
5. **Given** the breaker is closed and the AI call fails, **When** the client receives the
   response, **Then** it is HTTP 502 with `{"message": "AI service error"}` and the inquiry is
   audited with outcome `ai_failure`.

---

### User Story 4 - Operate and demonstrate the service safely (Priority: P3)

An operator (or a reviewer) starts the gateway with one command, checks that it is healthy, and
can simulate AI failures for demonstrations without exposing that switch in normal operation.

**Why this priority**: required for deployment and for the recorded demo, but it adds no end-user
value by itself.

**Independent Test**: start the container, query the health endpoint, toggle demo mode and
verify the failure-simulation switch only works when demo mode is on.

**Acceptance Scenarios**:

1. **Given** the service is started with valid configuration, **When** the health endpoint is
   queried, **Then** it reports healthy and the container platform marks the service healthy.
2. **Given** the encryption key is missing or invalid, **When** the service starts, **Then** it
   refuses to start with an explanatory error that does not print the key.
3. **Given** demo mode is off, **When** a request carries `x-simulate-failure: true`, **Then** the
   header is ignored.
4. **Given** demo mode is on, **When** a request carries `x-simulate-failure: true`, **Then** the
   AI call fails for that request.
5. **Given** a configured AI failure rate between 0 and 1, **When** many inquiries are processed,
   **Then** AI calls fail at approximately that rate; a rate outside 0–1 prevents startup.

---

### Edge Cases

- A card number directly followed by other digit groups (for example an expiry date or CVV
  separated by a space) still has its card portion redacted.
- Digit sequences longer than 19 digits are not cards; 10 or more consecutive digits are not SSNs.
- An email address that contains digits looking like a card or SSN is redacted as an email
  (emails are processed first).
- Look-alike digits (for example full-width "４１１１") or invisible characters inserted inside
  personal data must not let it bypass redaction.
- Pathological inputs (10 kb of repeated characters, `@` signs or digits) are processed in bounded
  time.
- Several occurrences of each personal data type in one message are all redacted.
- A `userId` that itself contains personal data (for example an email address or 9 digits) is
  rejected with HTTP 400, because identifiers are stored in plaintext.
- Requests rejected by validation (400/413) are not audited; they are logged without content.
- Concurrent requests while the trial call runs are answered "Service Busy".
- Results of AI calls that started before the breaker changed state do not change the new state.
- A corrupted audit store makes requests fail closed (server error), never silently skip auditing.
- A malformed JSON body that contains personal data is rejected without echoing or logging it.

## Requirements *(mandatory)*

### Functional Requirements

**Inquiry intake**

- **FR-001**: The system MUST accept inquiries at `POST /secure-inquiry` with a JSON body containing
  exactly `userId` (text) and `message` (non-empty text).
- **FR-002**: The system MUST reject bodies that fail validation (missing, extra or wrongly typed
  fields, empty message, malformed JSON, non-JSON content) with HTTP 400 and a generic error that
  names the invalid known fields without echoing their values; unknown fields are reported
  generically, without repeating their client-supplied names.
- **FR-003**: The system MUST reject request bodies larger than 10 kb with HTTP 413.
- **FR-004**: The `userId` MUST be an opaque identifier of 1–64 characters from `[A-Za-z0-9._-]`
  that contains no detectable personal data; otherwise the request is rejected with HTTP 400.
- **FR-005**: Every response MUST carry a server-generated request id (`X-Request-Id` header) that
  equals the id of the corresponding audit entry.
- **FR-006**: The system MUST expose `GET /health` reporting service status for container health
  checks.

**Sanitization**

- **FR-007**: Before detection, text MUST be canonicalized (Unicode compatibility normalization
  and removal of invisible formatting characters).
- **FR-008**: Email addresses MUST be replaced with `<REDACTED: EMAIL>`.
- **FR-009**: Credit card numbers MUST be replaced with `<REDACTED: CREDIT_CARD>`: 13–19 digits,
  optionally grouped with single spaces or dashes, passing the Luhn checksum, aligned with digit
  group boundaries and not part of a longer unseparated digit sequence.
- **FR-010**: SSNs MUST be replaced with `<REDACTED: SSN>`: `XXX-XX-XXXX`, `XXX XX XXXX`, or exactly
  9 consecutive digits not part of a longer number.
- **FR-011**: Redactions MUST be applied in this order: emails, then credit cards, then SSNs.
- **FR-012**: Sanitization MUST be deterministic, free of side effects, and complete in bounded
  time for any input up to the size limit (no catastrophic pattern backtracking).

**AI call**

- **FR-013**: Only the sanitized message MAY be sent to the AI provider.
- **FR-014**: The mock AI provider MUST answer `Generated Answer.` after a configurable delay
  (default 2 seconds).
- **FR-015**: AI failures MUST be simulable through a configurable failure rate (0–1, default 0)
  and a per-request `x-simulate-failure: true` header that is honored only when demo mode is on.
- **FR-016**: AI calls that exceed a configurable timeout (default 5 seconds) MUST count as
  failures.
- **FR-017**: An AI failure while the breaker is closed MUST return HTTP 502 with
  `{"message": "AI service error"}`.
- **FR-034**: A successful inquiry MUST return HTTP 200 with
  `{"answer": "<AI answer>", "redactedMessage": "<sanitized message>"}`.

**Circuit breaker**

- **FR-018**: The breaker MUST have three states, CLOSED, OPEN and HALF_OPEN, and start CLOSED.
- **FR-019**: The breaker MUST open after 3 consecutive AI failures.
- **FR-020**: While OPEN, inquiries MUST be answered immediately with HTTP 503,
  `{"message": "Service Busy"}` and a `Retry-After` header (whole seconds until a trial is
  allowed, minimum 1), without calling the AI provider.
- **FR-021**: After the reset timeout (default 30 seconds) the breaker MUST move to HALF_OPEN and
  allow exactly one trial call: success closes it, failure re-opens it for a new full timeout.
  Other inquiries during the trial are answered as in FR-020.
- **FR-022**: Any successful AI call MUST reset the consecutive failure count.
- **FR-023**: Results of AI calls that started before the most recent state change MUST NOT
  change the breaker state.

**Audit log**

- **FR-024**: The system MUST append one audit entry per audited inquiry to `data/audit-log.json`
  (default path, configurable) with: `id` (UUID), `userId`, `timestamp` (ISO-8601, UTC), `outcome` (`success` | `ai_failure` |
  `circuit_open`), `redactedMessage` (plaintext) and `encryptedOriginal` (`iv`, `authTag`,
  `ciphertext`).
- **FR-025**: The original message MUST be encrypted with AES-256-GCM using a unique random IV per
  entry, storing the authentication tag, with the ciphertext bound to its entry id.
- **FR-026**: The key MUST come from `AUDIT_ENCRYPTION_KEY` (32 bytes, base64). The service MUST
  refuse to start if it is missing or invalid.
- **FR-027**: Audit writes MUST be atomic (temporary file + rename) and serialized so concurrent
  requests can never corrupt the log.
- **FR-028**: If an audit entry cannot be persisted, the system MUST respond with HTTP 500 and MUST
  NOT return the AI answer (fail closed).
- **FR-029**: Only inquiries that pass validation MUST be audited (outcomes `success`,
  `ai_failure`, `circuit_open`); requests rejected with 400/413 are not audited.
- **FR-030**: An authorized operator holding the key MUST be able to recover the original message
  of a single audit entry with an offline tool; tampered entries MUST be rejected.

**Privacy of operations**

- **FR-031**: The original message (or any fragment of it) MUST NOT appear in logs, error messages
  or error responses. Logs carry only request id, outcome, status, duration and redaction counts.

**Deployment and configuration**

- **FR-032**: The service MUST run as a container started with a single command, with the health
  check wired in, running as a non-root user and persisting the audit data outside the container.
- **FR-033**: All settings MUST come from environment variables with documented defaults; invalid
  values MUST prevent startup.

### Key Entities *(include if feature involves data)*

- **Inquiry**: a request from a client on behalf of a user: `userId` and `message`. The message is
  transient and never stored in plaintext.
- **Sanitization Result**: the redacted message plus the number of redactions per type.
- **Audit Entry**: the permanent record of one audited inquiry (fields in FR-024).
- **Encrypted Payload**: the encrypted original message: initialization vector, authentication tag
  and ciphertext.
- **Circuit Breaker**: state (CLOSED/OPEN/HALF_OPEN), consecutive failure count, time it opened,
  and whether a trial call is in progress.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of the personal data samples in the acceptance corpus (emails, valid cards in
  every supported format, SSNs in every format) are redacted before reaching the AI provider;
  0 occurrences of raw personal data in AI inputs, logs or plaintext audit fields.
- **SC-002**: 0 card-like numbers with an invalid checksum in the corpus are labeled as credit
  cards.
- **SC-003**: While the AI provider is considered degraded, callers get the "Service Busy" answer
  in under 50 ms, instead of waiting 2 seconds or more per attempt.
- **SC-004**: After 50 simultaneous inquiries the audit store holds exactly 50 entries and remains
  readable (0 lost or corrupted entries).
- **SC-005**: 100% of audit entries decrypt back to the exact original with the key, and 100% of
  tampered entries are rejected.
- **SC-006**: Sanitizing any input up to the size limit, including adversarial patterns, takes
  under 50 ms.
- **SC-007**: A reviewer can start the service with one command and see it reported healthy within
  30 seconds of the build finishing.
- **SC-008**: The service refuses to start in 100% of the tested missing or invalid key scenarios.

## Assumptions

- One service instance writes the audit store; the JSON file is a mock database (no multi-process
  locking, rotation or retention policy in scope).
- Caller authentication, authorization and rate limiting are handled upstream and are out of scope.
- Redaction favors recall over precision: over-redaction (for example any standalone 9-digit
  number, as the brief defines) is acceptable; missing personal data is not.
- Scope covers emails, payment card numbers and US SSNs only. Phone numbers, names, addresses and
  other identifiers are out of scope.
- Emails follow common address syntax (local part up to 64 characters, domain up to 253 with a
  letter-only top-level domain); quoted local parts and internationalized addresses are out of
  scope.
- Defaults: AI delay 2 s, AI timeout 5 s, breaker reset timeout 30 s, failure threshold 3.
- Key rotation and key management systems are out of scope; the key is provided by the operator.
- The description provided for this feature was cut off inside the circuit breaker section.
  Requirements after that point come from the original assignment brief (Docker/compose
  deployment and a recorded local demo).
