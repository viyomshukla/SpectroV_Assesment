# WebIntentOS

State a goal in plain language, and the app carries it out on its own screens and data.

Built for problem statement **SNH-WD-05: Intent-Based Web Navigation**.

Type "Find why #4821 failed and retry it" and the app opens the payment, finds the cause, waits for your approval, retries the payment, confirms the result and records every step. It is not a chatbot: goals change the app's real pages, filters and records.

The demo is a payment operations console. Payments, gateways and sign-in are simulated.

## Quick start

Requires Node.js 24. No database setup is needed.

```sh
npm install
npm run dev
```

Open http://127.0.0.1:5173. This one command starts both the client and the API server.

### Use Groq (optional)

Without a key, built-in rules handle common wording. To understand freer wording, use [Groq](https://console.groq.com/keys):

1. Copy `.env.example` to `.env`.
2. Set `GROQ_API_KEY`.
3. Restart the app.

Each goal sends Groq your text, the current page path and the customer names. Never commit `.env`.

| Setting | Purpose | Default |
|---|---|---|
| `GROQ_API_KEY` | Turns on the Groq parser | Built-in rules only |
| `GROQ_MODEL` | Must support Groq's strict structured outputs | `openai/gpt-oss-120b` |
| `STEP_DELAY_MS` | Pause before each attempt at a step, so people can follow along | `700` |
| `PORT` | API server port. `npm run dev` expects the default | `8787` |
| `HOST` | API server address. Hosting platforms need `0.0.0.0` | `127.0.0.1` |

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Starts the client (5173) and API (8787) for development |
| `npm run build`, then `npm start` | Serves the built app at http://127.0.0.1:8787 |
| `npm run reset` | Restores the sample data and clears all history. Stop the app first |
| `npm test` | Runs the automated tests |
| `npm run typecheck` | Checks TypeScript types |

Run either `npm run dev` or `npm start`, not both: they use the same API port.

## How it works

```mermaid
flowchart LR
  A[Goal] --> B[Parse intent]
  B --> C[Build and validate workflow]
  C --> D[Check permissions]
  D --> E{Changes data?}
  E -- Yes --> F[Ask for approval]
  E -- No --> G[Run step]
  F --> G
  G --> H[Verify stored state]
  H -- Problem --> I[Recover or ask]
  I --> G
  H -- OK --> J[Done]
```

| Required capability | How it is met | Code |
|---|---|---|
| Understand intent | Groq, with built-in rules as fallback | `server/planner/` |
| Convert to actions | Only 11 registered actions, with validated inputs | `server/actions.ts` |
| Validate permissions | Checked when planning and again before each step | `server/permissions.ts`, `server/engine.ts` |
| Construct a workflow | Repeated and already covered steps are removed | `server/engine.ts` |
| Execute permitted actions | Runs in order, after approval if data will change | `server/engine.ts` |
| Detect failures | Each step re-reads stored data to verify its result | `server/actions.ts` |
| Recover or clarify | Retries, switches gateway or asks the user | `server/actions.ts`, `server/engine.ts` |
| Auditable trail | Hash-chained log that reveals edited entries | `server/audit.ts` |

### Safety rules

- The parser only proposes steps. The server rejects unknown actions and invalid inputs.
- The built-in rules never guess which payment to change; the goal must identify it. Groq is instructed the same way, and nothing that changes data runs without approval.
- Each step has an idempotency key, so repeating it cannot charge or refund twice.
- A workflow stops at the first denied step. Steps already completed are kept.
- Reversible changes can be undone. Permanent steps are labelled before approval.

## Roles

Choose a demo user at the top right.

| | Viewer | Support | Manager |
|---|---|---|---|
| View payments and products | Yes | Yes | Yes |
| Flag a payment, send a card update link | No | Yes | Yes |
| Refund | No | Up to ₹5,000 | Yes |
| Prepare reports | No | Yes | Yes |
| Retry payments, export reports | No | No | Yes |
| Audit trail | Own activity | Own activity | Everyone |

## Demo

Run `npm run reset` on the day, because sample payments are dated relative to the reset.

1. As Manager, turn on the **NovaPay** switch under **Simulate outage**. Enter "Find why #4821 failed and retry it" and approve. The app switches gateway and charges once.
2. Enter "Retry #4822" and approve. The card has expired, so the app asks what to do.
3. Enter "Investigate today's failed transactions". The page regroups by root cause.
4. Enter "Prepare a report using last month's data and export it" and approve. Download the CSV.
5. As Support, enter "Refund #4816". It exceeds the role's limit, so it is denied.
6. As Manager, open **Audit trail**.

## Deployment

The client runs on Vercel and the API on Render's free plan. Vercel forwards `/api` to Render, so the browser sees one address.

1. **Render:** choose **New > Blueprint**, pick this repository, and enter `GROQ_API_KEY` when asked. Settings come from `render.yaml`.
2. Check that `https://<your-service>.onrender.com/api/users` returns the three demo users. If the address differs from the one in `vercel.json`, update `vercel.json` and push.
3. **Vercel:** choose **Add New > Project** and import this repository. Settings come from `vercel.json`.

Render's free plan sleeps after 15 idle minutes and takes about a minute to wake. Sample data and history reset whenever it restarts.

## Project structure

```
server/     API, workflow engine, actions, permissions, audit log
  planner/  Groq and rule-based intent parsers
shared/     Types used by the client and server
web/        React client
test/       Automated tests
data/       Local SQLite database, created on first run
```

**Stack:** React, TypeScript, Vite, Node.js, Express, SQLite (built into Node), Zod, Groq, Server-Sent Events.

## Limitations

- Demo sign-in has no passwords, and sessions are lost when the server restarts. Anyone who can open it can act as any role and shares the same data, so never put real data in it.
- Payments, gateways and card update links are simulated. No money moves and no messages are sent.
- The built-in rules understand limited wording.
- The audit log detects edited entries, but not removal of the newest ones.
- Node marks its built-in SQLite as experimental, so a warning appears at startup.

## Troubleshooting

| Message | Fix |
|---|---|
| `Port 8787 is already in use` or `Found another Vite dev process` | Another copy is running. Use it, or press `Ctrl+C` in its terminal |
| `.env not found` | Harmless. The app uses the built-in rules |
| The panel says "Parsed by built-in rules" although a key is set | Restart the app, then check **Audit trail** for a **Planner fallback** entry |
