Reply Go Bot

A Facebook Messenger webhook for the Reply go Meta application.

The bot automatically sends one fixed Arabic reply to every eligible incoming message received by the connected Facebook Page.

Automatic reply:

«شكراً لتواصلك معنا، سنكون سعداء بمساعدتك.»

---

1. Features

- Automatically replies to incoming Facebook Page messages.
- Uses the Messenger Send API.
- Supports Meta webhook verification.
- Verifies "X-Hub-Signature-256" using HMAC-SHA256 and the Meta App Secret.
- Uses constant-time signature comparison.
- Ignores message echoes, postbacks, delivery receipts, and read receipts.
- Never replies to messages sent by the Page itself (no reply loops).
- Reply text can be changed with the "AUTO_REPLY_TEXT" environment variable.
- Prevents duplicate replies by remembering message IDs ("mid") in memory for 24 hours.
- Skips messages outside the standard 24-hour messaging window.
- Retries a failed reply internally, for temporary errors only (see "Sending, retries and failures").
- Stops gracefully on SIGTERM (see "Graceful shutdown").
- Does not save message contents or user IDs.
- Does not require a database or external npm dependencies.

2. Webhook Endpoints

The application uses the following endpoints:

Method| Endpoint| Purpose
GET| "/webhook"| Meta webhook verification
POST| "/webhook"| Receive and process Messenger events

Railway Callback URL

After generating a public Railway domain, configure the following Callback URL in Meta:

"https://reply-go-bot-production.up.railway.app/webhook"

Do not use the root domain without "/webhook".

3. Environment Variables

Configure these variables in Railway:

Variable| Description| Source
"VERIFY_TOKEN"| Secret verification string shared with Meta| Created by the developer
"APP_SECRET"| Meta application secret| Meta App Settings → Basic
"PAGE_ACCESS_TOKEN"| Facebook Page access token| Meta Messenger API Settings
"PORT"| HTTP server port| Railway or hosting provider
"AUTO_REPLY_TEXT"| Optional. The fixed reply sent for every eligible message (max 2000 characters)| Set by the developer
"SHUTDOWN_GRACE_MS"| Optional. Milliseconds to wait for in-flight replies on SIGTERM (default 8000)| Set by the developer

Changing the reply text

- Set "AUTO_REPLY_TEXT" in Railway (Variables tab), then redeploy or restart the service.
- If the variable is missing, empty, or longer than 2000 characters, the built-in default reply is used.
- The same text is sent for every eligible incoming message. It does not depend on the message content.
- The startup log shows only whether the text came from the variable or the default, and its length.
- Arabic text, symbols and emoji are sent as-is. For a line break, enter a real new line in the variable value. A literal backslash followed by n is NOT converted and would be sent as those two characters.
- The application does not read a ".env" file. Set the variables in the hosting panel or in your shell (Node 20.6+ can also use "node --env-file=.env src/index.js").

Important

- "APP_SECRET" and "PAGE_ACCESS_TOKEN" must belong to the same Meta application and connected Facebook Page.
- "VERIFY_TOKEN" must match the value entered in Meta's webhook configuration.
- Never commit secrets to GitHub.
- Never expose access tokens in logs, screenshots, or public documentation.

Sending, retries and failures

Meta receives "200 OK" before the reply is sent, so Meta does NOT redeliver an event whose reply failed. The bot therefore retries by itself, within these fixed limits:

- Each Graph API request times out after 10 seconds.
- At most 3 attempts per message (the first try plus up to 2 retries), waiting 0.5 s and then 1 s between attempts.
- Retried (temporary): network errors, timeouts, HTTP 5xx and HTTP 429.
- Not retried (permanent): other 4xx errors, such as an expired or invalid token or a message outside the messaging window.
- If all attempts fail, that reply is lost. It is not queued or retried later.

Log events (JSON lines, never message text, user IDs or tokens):

Event| Meaning
"replied"| Reply sent. "attempts" shows how many tries were needed.
"send_retry"| A temporary failure, about to retry. Fields: "attempt", "error", "status", "code", "subcode".
"send_failed"| Gave up. Fields: "error", "transient", "attempts", "status", "code", "subcode".

"code" and "subcode" are Meta's numeric "error.code" and "error.error_subcode" (for example 190 means an invalid or expired access token). Meta's error message text is never logged.

Graceful shutdown

On SIGTERM or SIGINT the bot stops accepting new deliveries, lets replies already in progress finish (up to "SHUTDOWN_GRACE_MS", default 8 seconds), then exits.

- Exit code 0: everything finished. Log event "shutdown_complete".
- Exit code 1: some replies were still running when the wait ended. Log event "shutdown_forced" with the number pending. Those replies are lost.
- A delivery that reaches the server while it is shutting down gets "503", so Meta retries it later.
- Duplicate protection lives in memory only. After a restart it starts empty, so Meta redelivering an old event can produce a second reply.
- Use a single instance. Several instances do not share duplicate protection.

4. Meta Developers Configuration

Open the Meta Developers dashboard and select the Reply go application.

Step 1: Messenger Setup

1. Open Use Cases.
2. Select Engage with customers on Messenger.
3. Open Messenger API Settings.
4. Connect the Facebook Page.
5. Generate a Page Access Token.

Step 2: Configure Webhooks

Open the webhook configuration section.

Enter:

Callback URL

"https://reply-go-bot-production.up.railway.app/webhook"

Verify Token

Enter exactly the same value configured as "VERIFY_TOKEN" in Railway.

Click Verify and Save.

Step 3: Subscribe to Events

Subscribe the connected Facebook Page to the "messages" webhook event.

The application ignores postbacks, echoes, delivery receipts, and read receipts.

Additional events should only be enabled if required by future code changes.

5. Railway Deployment

The project is designed to run on Railway.

1. Connect the GitHub repository.
2. Deploy the project.
3. Configure all required environment variables.
4. Generate a public domain.
5. Confirm that the deployment is active.
6. Configure the Meta webhook using the public domain and "/webhook" endpoint.

Start Command

npm start

The application starts using:

node src/index.js

Railway provides the listening port through the "PORT" environment variable.

6. Local Development

Requires Node.js 18 or newer.

Install no external dependencies.

npm test
npm start

For local development, create a ".env" file based on ".env.example".

Never commit ".env" to GitHub.

7. Privacy and Security

- No database is used.
- No message text is stored.
- No Facebook user IDs are stored.
- No access tokens or application secrets are written to logs.
- Duplicate message IDs are held in memory for up to 24 hours.
- Duplicate tracking is lost when the application restarts.
- Hosting providers may retain their own infrastructure logs.
- Data deletion requests can be submitted through the contact email.

8. Messaging Policy

The bot respects Meta's standard 24-hour messaging window.

Messages outside the permitted window are skipped.

The application does not attempt to bypass Meta messaging restrictions or platform policies.

9. Contact

Project: Reply go

Operator: Reply go Team

Email: Metabot01@outlook.sa

Jurisdiction: People's Democratic Republic of Algeria

---

Reply Go Bot — Automated Messenger Replies

---

Reply Go Platform: dashboard and visual Flow Builder

The same process now also serves a private single-admin dashboard (Arabic RTL / French, dark mode, phone and desktop) with a drag-and-drop flow editor. The webhook and the fixed-reply behaviour above are unchanged: if no active flow matches a message, the fixed reply is still sent (this fallback can be turned off in Settings). To run the old bot exactly as before, set "DISABLE_PLATFORM=1".

Run locally

1. Node.js 22.13 or newer is required (the database is the built-in "node:sqlite", currently flagged experimental by Node; no npm packages are needed).
2. Set the variables (see ".env.example"; the app does not read ".env" by itself), for example:

   VERIFY_TOKEN=... APP_SECRET=... ADMIN_PASSWORD=<at least 10 characters> npm start

3. Open http://localhost:3000/app/ and sign in with user "admin" (or ADMIN_USERNAME) and ADMIN_PASSWORD.

PAGE_ACCESS_TOKEN is optional in platform mode: a Page connected through Facebook Login is used first, otherwise the variable is used.

Architecture (all in this repository)

- Frontend: "public/" (plain JavaScript modules, no build step, no inline scripts, strict CSP). The editor never receives secrets.
- Backend API: "src/api/" (JSON under /api, session cookie HttpOnly + SameSite=Lax, CSRF token on every write, login rate limiting, input validation).
- Flow Engine: "src/flow/engine.js" (pure executor, no network or database), node types in "src/flow/nodes.js" (add a type there: normalize, check, handles, run), validation in "src/flow/validate.js", orchestration in "src/flow/runner.js".
- Messenger integration: "src/messenger.js" (Send API with timeout and bounded retries; shared by the fixed reply and the flows) and "src/app.js" (webhook).
- Database: "src/db.js" + "migrations/*.sql" (applied in order inside transactions, checksums recorded), queries in "src/store.js".

Node types: Start/Trigger (optional keyword filter), Text Message, Condition (contains / equals / starts with / ends with / any word / all words, combined with AND/OR, True and False outputs), Delay (1 s to 23 h), Random (weighted paths), Action (typing indicator, mark as seen), End.

Rules of execution

- One flow runs per message. Active flows are tried in priority order (reorder them in the Flows page); the flow marked "default" is tried last. A flow may be limited to one connected Page.
- A run is limited to 50 steps and 10 sent messages. Loops are rejected at activation.
- A flow with validation errors cannot be activated; saving an active flow that becomes invalid pauses it.
- Each Messenger message id is processed once (durable de-duplication, only a hash is stored for 24 h).
- Delay does not block the webhook. The run waits in the database and a timer resumes it, also after a restart. If the service was stopped in the middle of a step, that run is marked "interrupted" and not repeated (at-most-once, so no duplicate messages). A resumed run outside Messenger's 24-hour window is failed, not sent.
- Test Mode simulates a flow in the server without contacting Facebook (delays are skipped). Real sending exists only as an explicit, confirmed "test send" on a connected Page.

Data stored (also see the published privacy policy, which must be updated before going live with this version)

- Flows, settings, Pages, admin account (scrypt hash), sessions (hash of the token).
- Run history and error log: outcomes and short codes only; no message text and no user id. Kept 30 days.
- While a run is waiting on a Delay: the sender id and message text, AES-256-GCM encrypted, erased when the run ends.
- Page access tokens: AES-256-GCM encrypted, never returned by the API.

Persistence on Railway (not set up here)

The database is one file ("DB_PATH", default "./data/replygo.db"). On Railway attach a Volume and point DB_PATH to it (for example /data/replygo.db), otherwise data is lost at every deploy. Set ENCRYPTION_KEY (64 hex characters) so stored tokens do not depend on APP_SECRET, and COOKIE_SECURE=1 behind HTTPS.

Facebook Login (connect a Page)

Set FB_APP_ID and FB_REDIRECT_URI (https://YOUR-HOST/api/facebook/callback, also listed as a valid OAuth redirect URI in the Meta app). The default permissions requested are pages_show_list and pages_messaging. This does not replace Meta App Review or Business Verification: in Development mode only people with a role in the app can use it. This code path is covered by tests with a mocked Graph API only; it has not been tried against real Meta.
