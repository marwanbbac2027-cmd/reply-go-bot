# reply-go-bot

Messenger webhook for the Facebook Page app **Reply go**. For each incoming user message it sends one fixed reply:

> شكراً لتواصلك معنا، سنكون سعداء بمساعدتك.

## Behaviour

- `GET /webhook` – Meta verification handshake (`hub.verify_token`).
- `POST /webhook` – verifies `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with `APP_SECRET`, constant-time compare) before parsing anything.
- Replies only to real user messages. Echoes, postbacks, delivery/read receipts are ignored.
- No duplicate replies: message IDs (`mid`) are remembered in memory for 24 h.
- Messages older than the 24 h standard messaging window are skipped.
- If the Send API fails, the `mid` is released so a Meta redelivery can retry.
- Logs are JSON lines with event type and outcome only: no message text, no user IDs, no tokens.
- Nothing is written to disk or a database.

## Run

```
cp .env.example .env   # local only; never commit .env
# set the variables in your shell or host panel
npm start
npm test
```

Requires Node 18+. There are no npm dependencies: the server uses Node's built-in `http` and `fetch` (the originally planned Express was not used, to keep the project dependency-free and fully testable offline).

| Variable | Source |
|---|---|
| `VERIFY_TOKEN` | any long random string you choose; paste the same value in Meta's webhook form |
| `APP_SECRET` | Meta app → Settings → Basic |
| `PAGE_ACCESS_TOKEN` | Meta app → Messenger → API settings → generate token for the Page |
| `PORT` | set by most hosts |

Secrets live only in environment variables. See `docs/META_SETUP.md` for the Meta side.
