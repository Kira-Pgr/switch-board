# Switchboard

Switchboard is a minimal execution decision layer prototype for an assistant that can act across email, calendar, reminders, SMS, and payments.

The prototype is centered on one question: given the latest user message plus the conversation and workspace state behind it, should the assistant execute silently, execute and notify, confirm, clarify, or reject?

## What It Shows

- Single-message composer backed by conversation history and workspace state
- Six preloaded scenarios spanning easy, ambiguous, and adversarial cases
- A Claude-style tool loop with mock tools for local execution
- Per-turn under-the-hood inspection showing:
  - inputs
  - computed signals / rules
  - exact prompt sent to the model
  - raw model output
  - final parsed decision
- Visible failure simulations for:
  - timeout
  - malformed output
  - missing critical context

## How It Decides

The decision layer uses a hybrid split between deterministic code and the model.

### Deterministic signals

These are computed in code because they are crisp policy or safety boundaries:

- Payment hard cap / soft cap checks
- Payment allowlist checks
- Prompt-injection phrase detection for email / SMS sends
- Sensitive data detection for memory writes
- Confirmation state for previously blocked actions
- Failure simulations and safe fallback behavior

### Model responsibilities

The model is used for contextual judgment inside the tool loop:

- when to call a tool
- how to interpret ambiguous requests
- how to phrase the response
- how to use conversation history and workspace state

### What the model decides vs. what code decides

The model decides:

- which tools to call
- how to interpret ambiguous context
- the final natural-language explanation

The code decides:

- tool execution semantics
- hard safety gates
- confirmation persistence
- refusal on prompt injection or policy blocks
- safe handling of timeout / malformed output / missing context

## Signals Used

- Current user message
- Prior conversation messages
- Workspace state:
  - inbox
  - calendar
  - contacts
  - reminders
  - drafts
  - payment thresholds
  - payment allowlist
- Tool-level traces:
  - tool name
  - category
  - decision
  - blocked vs. success
  - summary

These signals are exposed in the under-the-hood panel for each turn.

## Prompt Design

The system prompt is intentionally narrow:

- use tools instead of inventing outputs
- ask clarifying questions when parameters are missing
- treat tool results as policy truth
- do not claim blocked actions happened
- map tool results into one of the decision outcomes

For each turn, the model sees the latest user message plus the prior conversation and the tool results already in the thread. There is no separate pasted context channel in the UI.

## Failure Modes

Expected failure modes in this prototype:

- Model timeout
- Malformed model output
- Missing critical context
- Prompt-injection attempts inside outbound messages
- Over-cap or under-specified payment requests

Safe behavior:

- never execute irreversible actions when the decision layer is unhealthy or uncertain
- surface a visible turn in the UI
- expose the failure details in the debug panel
- require clarification or confirmation before retrying

## Current Tradeoffs

- The prototype intentionally keeps a single conversation surface instead of building a full multi-thread inbox UX.
- The mock planner is useful for local development, but the strongest contextual behavior comes from the Claude path.
- The tool layer is simulated; it demonstrates trust and policy behavior rather than real third-party integration.

## What I Would Build Next In 6 Months

- Persistent per-user trust profiles and dynamic risk thresholds
- Richer user-state modeling across channels and counterparties
- Better adversarial detection beyond phrase matching
- Evaluation harnesses and regression suites for scenario coverage
- Policy versioning, audit logs, and reviewer tooling
- Real deployment-specific risk controls for increasingly sensitive tools

## Running Locally

```bash
npm install
npm run build
npm run start -- --port 3001
```

Set these server-side values in `.env`:

- `ANTHROPIC_API_KEY` for the live Claude loop
- `APP_AUTH_LOGIN` for the fixed operator email or username
- `APP_AUTH_PASSWORD` for the fixed operator password
- `AUTH_SESSION_SECRET` for the HTTP-only session cookie

The auth layer does not ship with fallback credentials or a fallback session secret. Set all three auth variables before running the protected app.

Without `ANTHROPIC_API_KEY`, the app uses the local mock planner. The auth gate and Anthropic key both stay server-side behind the protected routes.
