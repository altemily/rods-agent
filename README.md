# RODS Agent

AI-powered personal finance agent

[![GitHub Actions CI](https://github.com/altemily/rods-agent/actions/workflows/ci.yml/badge.svg?branch=chore%2Frods-agent-modernization)](https://github.com/altemily/rods-agent/actions/workflows/ci.yml?query=branch%3Achore%2Frods-agent-modernization)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6)](package.json)
[![Node.js 24](https://img.shields.io/badge/Node.js-24-339933)](package.json)
[![License metadata: ISC](https://img.shields.io/badge/license_metadata-ISC-informational)](#license)

## Project overview

RODS Agent turns natural-language messages in Portuguese into structured BRL
transactions. The Telegram bot accepts messages from allowed users in private
chats, classifies expenses, income and savings-pot contributions, and attempts
to record eligible transactions in Supabase. It replies with the outcome and,
when available, concise feedback with a dry sense of humor.

This repository is Ariane Carvalho's public software engineering portfolio
demonstration.

## What it does

- Routes `/start`, `/status` and `/reset` to conversational onboarding with process-local state.
- Classifies messages with Gemini and uses a local fallback for simple inputs.
- Validates structured model output and converts eligible BRL amounts to integer cents.
- Looks up the Telegram sender in Supabase, then resolves that owner's category,
  payment method and, for contributions, savings pot.
- Confirms a recorded movement or reports when the outcome is uncertain.

Illustrative inputs with synthetic amounts:

| Message | Intended classification |
| --- | --- |
| `Gastei R$ 32,50 com lanche` | Expense |
| `Recebi R$ 600,00 por um freela` | Income |
| `Guardei R$ 80,00 para viagem` | Savings-pot contribution, if that pot exists for the owner |
| `Gastei R$ 1,005 com lanche` | The local parser rejects the three decimal places |

Illustrative feedback, written for this README: “O lanche durou dez minutos.
A despesa ganhou residência fixa no seu orçamento.” These examples are
explanatory illustrations, with no captured bot output.

## Architecture

The diagram shows the financial path. Onboarding and command routing run within
the same handler process. Classification can return a clarification request or
an unknown result without attempting a write.

~~~mermaid
flowchart LR
    telegram["Telegram"]
    subgraph handler ["Serverless handler and in-process modules"]
        webhook["Authenticated webhook"]
        agent["RODS Agent"]
        classifier["Financial classifier"]
        validation["Zod and monetary validation"]
        persistence["Supabase movement service"]
        feedback["Contextual feedback"]
        reply["Telegram reply service"]
    end
    gemini["Gemini API"]
    database["Supabase"]

    telegram -->|"Webhook update"| webhook
    webhook -->|"Allowed private message"| agent
    agent --> classifier
    classifier <-->|"Classification prompt and response"| gemini
    classifier -->|"Model output or local fallback"| validation
    validation -->|"Classification result"| agent
    agent -->|"Eligible movement and sender identity"| persistence
    persistence <-->|"Owner lookup and writes"| database
    persistence -->|"Write result"| agent
    agent -->|"After confirmed write"| feedback
    feedback <-->|"Contextual feedback"| gemini
    feedback -->|"Feedback when available"| agent
    agent -->|"Composed reply"| reply
    reply -->|"Reply to the user"| telegram
~~~

**Technology stack:** TypeScript, Node.js 24, Telegram Bot API, Gemini REST API,
Zod, Supabase and the Node.js test runner with `tsx`. The webhook uses a
Vercel-style serverless entry point.

### Project structure

~~~text
.github/              CI workflow and Dependabot configuration
api/telegram.ts      Webhook entry point
src/agent/           Routing, onboarding, classification, prompts and schemas
src/finance/         BRL validation, cents conversion and formatting
src/security/        Input limits and request timeouts
src/services/        Telegram, Gemini and Supabase adapters
supabase/migrations/ Migration for the Telegram user link
tests/               Webhook, classifier, finance and integration tests
docs/                Financial integrity notes
~~~

## Getting started

Clone the repository and install from the lockfile using **Node.js 24**:

~~~sh
git clone https://github.com/altemily/rods-agent.git
cd rods-agent
npm ci --ignore-scripts --no-audit --no-fund
~~~

### Running tests

~~~sh
npm run check
npm test
npm audit --omit=dev --package-lock-only --ignore-scripts
~~~

`check` runs TypeScript checking without emitting files. The test suite uses
synthetic data and mocks, so it needs no `.env`, service credentials or live
integrations. The audit command queries the npm registry. Use
`npm audit --package-lock-only --ignore-scripts` to include development dependencies.

### Environment variables

For a functional demo, use [`.env.example`](.env.example) as a template and supply
values through the runtime's environment configuration. The application reads
`process.env`. A local `.env` file must be loaded by the environment that runs
the handler. The repository provides no local server command.

| Variables | Purpose |
| --- | --- |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_ALLOWED_USER_IDS` | Bot credential, inbound webhook secret and comma-separated sender allowlist |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini access and optional model override |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Server-side database configuration |
| `SUPABASE_TELEGRAM_USER_KEY_MAP` | Optional mapping from Telegram sender ID to an existing `app_users.user_key` |
| `TELEGRAM_TIMEOUT_MS`, `GEMINI_TIMEOUT_MS`, `SUPABASE_TIMEOUT_MS` | Per-request timeouts in milliseconds |
| `ENABLE_DEV_SEED` | Optional synthetic onboarding seed, restricted to development |

A working demo requires a dedicated Telegram bot pointed at `/api/telegram`,
Gemini credentials for model-backed features and a disposable Supabase database
with the expected tables and owner records. The checked-in migration covers the
Telegram link on `app_users` and assumes that table already exists. The
application does not provision the rest of the schema.

## Continuous integration

The [CI workflow](.github/workflows/ci.yml) runs type checking and tests on
Ubuntu and Windows with Node.js 24. It audits production dependencies on
Ubuntu. Both runners passed for commit `6e9f27c` in the
[verified CI run](https://github.com/altemily/rods-agent/actions/runs/47740463265).
The workflow does not deploy the application.

## Security and engineering decisions

- **Authenticate before processing.** The webhook checks a shared secret with a
  timing-safe comparison, validates the JSON payload and update ID, and gates
  processing by private chat and sender allowlist.
- **Bound inputs and external work.** The webhook limits the request body to
  256 KiB and text to 4,096 Unicode code points. The application-side body
  check can occur after platform parsing. Gemini response bodies are capped at
  128 KiB. Default per-request timeouts are 5 seconds for Telegram and Supabase
  and 10 seconds for Gemini.
- **Treat model output as data.** Zod validates its structure. Monetary checks
  reject ambiguous amounts and precision beyond two decimal places. Storage and
  display use the same normalized cents. The authenticated sender determines ownership.
- **Protect operational data.** Logs omit complete IDs, message text, raw model
  output and credentials. Keep secrets in runtime environment variables. The
  server-side Supabase client uses a privileged key and applies owner filters to
  lookups, balance updates and compensating deletes. Those filters are
  application controls.
- **Handle uncertain writes explicitly.** The agent asks the user to check their
  history when a financial write cannot be confirmed. Telegram reply delivery
  is handled separately from the write.

See [Financial integrity](docs/financial-integrity.md) for the monetary policy,
write outcomes and the scope of the database checks.

## Known limitations

- Onboarding state lives in process memory and can be lost on restart or differ
  between serverless instances.
- The webhook validates update IDs without storing them. Repeated deliveries
  can record duplicate movements.
- Savings-pot contributions use multiple database operations with compensating
  writes. Partial state is possible.
- Correct operation depends on an external Supabase schema. The repository
  cannot establish production constraints, policies or database behavior.
- The validation evidence covers local tests and hosted CI with mocks. A recent
  end-to-end run in a live deployment has not been verified. Use this project
  as an engineering demonstration with synthetic data.

## License

[`package.json`](package.json) declares `ISC` metadata. The repository does not
currently include a standalone `LICENSE` file.

## Author

**Ariane Carvalho** · Mobile Software Developer

[GitHub: altemily](https://github.com/altemily)
