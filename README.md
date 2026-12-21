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
