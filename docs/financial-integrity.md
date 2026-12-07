# Financial integrity in the public RODS Agent

This repository is a portfolio implementation. The webhook accepts authenticated
Telegram updates and processes financial messages and onboarding only in private
chats. Other chat types are acknowledged without a reply. The webhook validates
the update identifier. It does not persist it or deduplicate deliveries.

The classifier and Supabase service validate positive BRL amounts. The application
rejects zero, negatives, non-finite values, ambiguous numeric tokens, precision
beyond two decimal places and amounts that cannot safely represent integer cents.
The local fallback accepts one unambiguous numeric token. A grouped Brazilian
amount needs explicit decimal cents, such as `1.234,56`. The JSON classifier
validates the original numeric spelling before JavaScript rounding can hide extra
digits. The stored amount and formatted confirmation both use normalized cents.
The application limit does not establish the SQL column range.

The privileged Supabase client resolves the owner from the authenticated Telegram
sender. Category, payment method and box lookups are scoped by owner and stop on
lookup errors or ambiguity. Balance updates and compensating deletions also use
owner filters. These application checks do not establish database-level
referential integrity or verify the deployed schema.

If transport fails after a write attempt, the result can be unknown. In that case
the agent asks the user to check their history before submitting another
movement. It does not retry writes. If feedback generation fails after a known
commit, the reply can still confirm the recorded amount. A Telegram delivery
failure is handled separately from the financial write.

A box contribution still uses multiple database requests. On a confirmed failure
the service can attempt owner-scoped compensation. It avoids further destructive
compensation when the write outcome is uncertain. Partial state is still
possible, including after unsuccessful compensation. A repeated update can
produce another movement. The tests simulate database and network behavior and
do not demonstrate transactions, concurrency guarantees, constraints or RLS.

Onboarding is process-local and may be lost after a restart or differ across
serverless instances. Depending on configuration, financial routing can take
precedence over an incomplete interview. The demo seed is restricted to explicit
local development. The public project is a demonstration and should be run with
synthetic data and disposable credentials and services.
