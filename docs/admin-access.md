# Administrator access

DMF authenticates users in the Worker with D1. The browser holds an opaque HttpOnly session cookie. The server checks its digest, expiry, the user’s verified email and the trusted role in `users`. Changing profile metadata does not grant administrative access.

Use `requireAdmin()` in every privileged action and handler before reading or modifying data. The proxy provides navigation redirects. Private R2 downloads also require a valid signed URL and an owner or administrator session. Public candidate queries select only approved fields for reviewed profiles within their publication window.

For an access issue, confirm the account identity privately and inspect email confirmation, account state and role in D1. Send the user through the website recovery flow if needed. Never store plaintext passwords, cookies or email tokens in issues, Git or logs. Old login sessions are invalid after migration.

Run `npm test` and `npm run test:smoke` to exercise session expiry, role checks, redaction, private document isolation and the authenticated request inbox. Use a local Worker with synthetic accounts for end-to-end login checks.
