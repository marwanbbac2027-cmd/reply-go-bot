# Meta setup checklist for Reply go

Verified against Meta's Messenger Platform documentation. Meta's UI changes; follow the wording on screen if it differs.

## 1. Prerequisites (owner action)
- [ ] Facebook Page that will receive messages, and admin access to it.
- [ ] Meta developer account and a Meta app (use case: Business / Messenger).
- [ ] Legal pages published over HTTPS (repo `reply-go-legal`, repo must be public for GitHub Pages) and placeholders filled.
- [ ] Bot deployed at a public HTTPS URL with the three env vars set.

## 2. App Settings → Basic
- [ ] Privacy Policy URL → `…/privacy-policy.html`
- [ ] Terms of Service URL → `…/terms.html`
- [ ] User Data Deletion → "Data deletion instructions URL" → `…/data-deletion.html`
- [ ] Contact email (required to go Live; must be a real address you control)
- [ ] App icon and category
- [ ] Copy **App Secret** → `APP_SECRET`

## 3. Messenger → Webhooks
- [ ] Callback URL: `https://<your-host>/webhook`
- [ ] Verify token: the exact `VERIFY_TOKEN` value
- [ ] Verify and save (the bot must be running first)
- [ ] Subscribe the Page to the field **`messages`** only (add `messaging_postbacks` only if you later use buttons)
- [ ] Generate the Page access token → `PAGE_ACCESS_TOKEN`

## 4. Permissions (request only these)
| Permission | Why |
|---|---|
| `pages_messaging` | send replies |
| `pages_manage_metadata` | subscribe the Page to webhooks |
| `pages_show_list` | list Pages the admin manages |

Note: Meta lists `business_management` as a dependency of `pages_messaging` and `pages_show_list`; declare it in the review submission if the form requires it. Do **not** request `pages_read_engagement` or anything else not needed.

## 5. Access level and review
- Development mode: only people with a role on the app (admin/developer/tester) and Pages you admin will work. Use this to test first.
- Serving the public needs **Advanced Access** for `pages_messaging`, via App Review: screencast of the real flow, clear usage description, working privacy URL, test instructions. Business verification may be requested by Meta.
- The app must be switched to **Live** for webhooks from non-role users.

## 6. Policy points to respect
- Reply only inside the 24 h window after the user's last message (the bot enforces this).
- One automatic acknowledgement per message; no promotional content outside the window.
- Provide a way to reach a human if you promise help.
- Do not store message content (the bot does not).

## 7. Test
1. With a tester account, message the Page.
2. Expect exactly one reply; send the same message again and check there is no extra reply per event.
3. Check the host logs show `replied` with no message text.
