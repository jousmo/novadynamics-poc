# How the AI was orchestrated (Part B)

This project was built with **Claude Code** (Claude Opus 5.5) driven through **Spec-Driven
Development** with [GitHub Spec Kit](https://github.com/github/spec-kit) (`specify-cli` 1.2.6,
`/speckit-*` skills).

The developer set the requirements, the guardrails and every product decision. The AI drafted
specs, design and code inside those guardrails. Tests, lint rules and a manual run against the
container checked every claim before it was committed.

## 1. Workflow and evidence

| # | Step | Who decided / what happened | Commit |
|---|------|-----------------------------|--------|
| 0 | Choose SDD + Spec Kit | Developer: "use SDD and write specs first" | `b6dcfc6` |
| 1 | `/speckit-constitution` | 7 non-negotiable security principles (PII boundary, fail closed, ReDoS-safe input, crypto hygiene, in-house breaker, test-first, minimal deps) | `3fcad9d` |
| 2 | `/speckit-specify` | The developer's detailed brief turned into 4 prioritized user stories, 34 testable requirements and 8 measurable success criteria | `3c42fa9` |
| 3 | `/speckit-clarify` | **4 decisions taken by the developer** (recorded in `spec.md › Clarifications`): 502 for AI failures; `userId` must be an opaque id without PII; only validated requests are audited; 200 returns `answer` + `redactedMessage` | `3c42fa9` |
| 4 | `/speckit-plan` | Stack, 20 researched decisions with rejected alternatives, data model, OpenAPI contract, quickstart; constitution gate: all PASS | `7980126` |
| 5 | `/speckit-tasks` | 55 tasks in 8 commit-sized phases, tests before code in every phase | `1375707` |
| 6 | `/speckit-analyze` | Found 0 critical, 1 medium, 5 low issues; **the developer approved** fixing all of them before coding | `cb7210b` |
| 7 | `/speckit-implement` | Phase by phase: tests (red) → code (green) → `npm run check` → one commit | `8076c3a` … `6bf5b42` |
| 8 | Polish | Docker hardening, CI, docs; quickstart's 13 scenarios executed against the running container | see `git log` |

Inputs the developer gave the AI (abridged):

- **Constitution and spec**: the original brief, plus explicit security constraints: Luhn
  validation, "ReDoS-safe, no nested quantifiers", "raw PII must never reach the AI", AES-256-GCM
  with a startup-validated key, atomic serialized writes, fail closed, a breaker without libraries.
- **Plan**: "Node.js 24 + TypeScript strict + Express 5, zod 4, node:crypto only, linear digit-group
  scan + Luhn for cards, eslint-plugin-regexp + adversarial perf tests, in-house breaker with
  injectable clock and epoch guard, temp file + fsync + rename, vitest + supertest, hardened Docker."
- **Implement**: "phase by phase; after each phase `npm run check` must be green, mark tasks, one
  Conventional Commit."

## 2. Guardrails that kept the AI honest

1. **Constitution as hard rules.** A plan that violates a principle must justify it (Complexity
   Tracking stayed empty).
2. **Tests before code.** Every phase started with failing tests. Security properties are asserted,
   not assumed:
   - the "external AI" is a spy that records every prompt, and a test proves no raw PII ever
     reaches it;
   - a privacy test pushes PII through every path (success, malformed JSON, 413, AI failure,
     unknown keys, URL path) and asserts that no log line and no error body contains it;
   - ReDoS performance tests feed adversarial 10 kb inputs with a 50 ms budget (worst observed
     ≈ 5 ms).
3. **Static analysis for regexes.** `regexp/no-super-linear-backtracking` and
   `regexp/no-super-linear-move` are build errors.
4. **Quality gate per commit.** Typecheck, lint and the full test suite run before each commit.
5. **Verification outside the tests.** The quickstart scenarios were run against the real
   container: 503 in **4.4 ms** versus 2 s per failing call, 0 PII lines in `docker compose logs`,
   `touch` fails on the read-only filesystem.

## 3. Where the AI output was corrected (and how it was caught)

| # | Issue | How it was found | Resolution |
|---|-------|------------------|------------|
| 1 | "No nested quantifiers" does not by itself guarantee linear time: adjacent overlapping quantifiers backtrack polynomially | Review of the brief during specification | Bounded quantifiers (RFC 5321 limits), lint rules, adversarial perf suite (research.md R6, R9) |
| 2 | A single card regex such as `(?:\d[ -]?){13,19}` greedily swallows `card + CVV`; the 19 digits fail Luhn and **the card leaks** | Design review (research.md R7) | Linear digit-group scan with Luhn on group-aligned spans |
| 3 | A preceding number could steal the start of a card: in `Order 14 4111 1111 1111 1111`, the span `14 4111 1111 1111` is itself Luhn-valid, and taking it would leak the last group | Found while writing sanitizer tests | Candidate spans are now chosen longest first without overlap; regression test added; research.md R7 updated |
| 4 | V8 `JSON.parse` errors quote the raw body (for example `… "{"message":"4111…" is not valid JSON`), and body-parser keeps it in `err.body` | Threat review of the error path | The error handler never logs or echoes body-parser messages; privacy test |
| 5 | `userId` is stored in plaintext, so an email or 9-digit id would land in the audit log unencrypted | Raised by the AI during clarify; **decided by the developer** | Opaque id pattern plus a PII check with the same sanitizer (400) |
| 6 | Unknown JSON keys and URL paths are client-controlled and can carry PII | Privacy test design | Unknown keys reported generically; access log whitelists known paths |
| 7 | The AI timeout (FR-016) had an implementation task but no test | `/speckit-analyze` (finding C1) | Tests: timeout → 502, and 3 timeouts open the breaker |
| 8 | Lint flagged a quadratic regex (`/=+$/`) in a test file, and a simplifiable base64 class | `eslint-plugin-regexp` | Rewritten (`replaceAll('=', '')`, `i` flag) |
| 9 | A hung HALF_OPEN trial would pin the breaker, and a late success could close an OPEN breaker | Breaker design review | Mandatory AI timeout (Constitution V); epoch guard ignores stale results (unit-tested) |
| 10 | TypeScript 7.0 is npm `latest`, but typescript-eslint supports `< 6.1` | Checked with `npm view` before installing | Pinned `typescript@~6.0` (research.md R1) |
| 11 | Spec Kit command names changed (`/speckit.plan` → `/speckit-plan` skills) | Verified with a trial `specify init` in a scratch directory | Used the installed version's actual commands |

## 4. What was deliberately not delegated

- **Product decisions**: status codes, the `userId` policy, the audit scope and the response shape
  (clarify), plus approval of every analysis remediation.
- **Acceptance**: each phase was reviewed against its checkpoint before the next one started.
- **Secrets**: the encryption key is generated locally (`openssl rand -base64 32`) into a gitignored
  `.env` and never shown to the AI or committed.

## 5. Reproduce the workflow

```bash
uv tool install specify-cli          # or: pipx install specify-cli
specify init --here --integration claude
# in Claude Code:
/speckit-constitution …  →  /speckit-specify …  →  /speckit-clarify
/speckit-plan …  →  /speckit-tasks  →  /speckit-analyze  →  /speckit-implement
```

The full Claude Code session can be exported with `/export` and added next to this file.
