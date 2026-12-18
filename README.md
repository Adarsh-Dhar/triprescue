# TripRescue
Recovers a self-booked flight + train journey, and never repeats an action without checking first.

## Run
Node 22.13+. TypeScript. `npm install`, `cp .env.example .env`, add your Gemini key, `npm run dev` (or `npm run build && npm start`), open http://localhost:3000. `npm run bench` for the failure test.

Agent API: `GET /api` lists the routes. All state is per-session via the `sid` cookie; POSTs return the new state.

## Design
`server.js` (API, risk rule, budget) → SQLite ledger → `worker.js` → `recovery.js` → `provider.js` (simulated).
Gemini reads tickets and ranks fixes. Payments and retries are plain code.

```mermaid
flowchart LR
  UI[Dashboard] --> S[server.js]
  S --> G[Gemini: read and rank]
  S --> L[(SQLite ledger)]
  W[worker.js + recovery.js] <--> L
  W -->|lookup, then act| P[Simulated provider]
```

## Demo
Delay flight → Crash worker after next booking → Approve → worker restarts → ledger shows "Verified by lookup".

## Investigator
When a reply is lost and lookup is down, it checks the booking list, ticket messages and bank statement.
Gemini reads the messages; plain code returns `booked` only on a unique full match, else `unsure`. It never rebuys.
`npm run bench:investigate` tests the rules; add `-- --gemini` to test real extraction.
All sources are simulated. A forged message with matching details would pass.
No false bookings in our final test runs; AI extraction can still make mistakes.

## Evals
`npm run eval` scores the investigator on `evals/messages.json` (50 synthetic messy messages) using real Gemini — needs `GEMINI_API_KEY` and `EVAL_DELAY_MS` for rate limits. `falseBooked` (said "booked" when it wasn't) must stay empty; `missed` is safe but worth watching. `-- --worst-case` swaps Gemini for an AI that always claims a perfect ticket, testing only the plain-code rules. `-- --file=evals/heldout.json` scores any other set in the same `[name, "booked"|"unsure", text]` format — run a held-out set once *before* changing rules, since tuning to the test inflates the score. Results so far: `evals/heldout-run1.txt` (before fixes), `evals/heldout-run2.txt` (after). Limits: all sets are synthetic; ~34 messages is a smoke test, not a benchmark.

## Deploy
Any single Node web service (e.g. Render): build `npm install`, start `npm start`, set GEMINI_API_KEY.

## Limits
Mock provider (in memory), per-browser trips, no login. Benchmark is simulated.
`npm run chaos` runs the real server, worker and provider in-process with a fake clock and a stand-in ticket reader. It assumes a ticket never appears after the money is returned, and models a crash as an injected error rather than a killed process.
AI-parsed fares are untrusted until the traveller confirms them (the fare is editable on the confirm screen). Each new booking is capped at ₹3000 and fares above ₹10,000 are rejected at parse time; fare and refund accuracy still depend on the traveller's confirmation.
# triprescue

## Agent layer
`monitor` (simulated flight feed, `worsening` or `recovering`) -> `planner` (Gemini picks read-only tools, then a train) -> `checker` (plain code: transfer time, seats, budget, fare cap, leave-by) -> traveller approval -> ledger and worker. AI suggests; only code and the traveller's approval can spend money. Waiting is decided by code: only when the delay is shrinking and the original train is narrowly missed. A failed booking triggers one replan without that train, then needs a new approval. Optional Telegram alerts (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `PUBLIC_URL`) never approve anything.

`npm run eval:planner` scores 30 seeded scenarios (add `-- --worst-case` for an AI that always picks an unsafe train). It reports unsafe final proposals (must be 0), model choices the checker blocked, and how often Gemini differs from the code default. Limits: trains, seats and delays are mock data; scenarios are synthetic; the planner is untested against real timetables.
