# Recruiter Intelligence

## Deploy

Build and deploy this branch on top of `private-hen` with PR #39. Startup registers the additive TypeORM migration `RecruiterIntelligence1794000000000` in the existing named Intelligence database. It creates `ri_*` tables and indexes. Existing Gmail audit data, recruitment processes, agency contacts, company research and handoffs are preserved. The default uses the current authenticated Intelligence owner and the existing private PostgreSQL database for CV bytes. Back up that database as part of normal deployment and keep its credentials and backups private.

| Setting | Purpose |
| --- | --- |
| `INTELLIGENCE_ALLOWED_EMAIL` | Existing application owner's login email. All new endpoints also use the app's existing JWT authentication. |
| `INTELLIGENCE_DB_HOST`, `INTELLIGENCE_DB_PORT`, `INTELLIGENCE_DB_USERNAME`, `INTELLIGENCE_DB_PASSWORD`, `INTELLIGENCE_DB_DATABASE`, `INTELLIGENCE_DB_SCHEMA`, `INTELLIGENCE_DB_SSL` | Existing separate Intelligence connection. Its role needs migration and table access. |
| `RECRUITER_GMAIL_POLLING_ENABLED=true`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` | Uses the sole existing poller and Gmail OAuth client. Verify that the previous standalone poller is off first. Follow [the Phase 1B activation instructions](recruiter-agent-recovery.md). |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Web extraction and optional Job Watch fallback. Draft generation uses OpenAI when available. Existing model defaults apply. |
| `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL` | Optional alternate draft provider if OpenAI is unconfigured. Existing automatic company research still uses its own Phase 1B configuration. |
| `TAVILY_API_KEY`, `FIRECRAWL_API_KEY` | Bounded public-web discovery. |
| `RECRUITER_INTELLIGENCE_WEB_ENABLED` | Daily web discovery defaults on when all required keys are set. Set to `false` to pause daily runs. The owner may still queue a manual run. |
| `RECRUITER_INTELLIGENCE_WEB_SOURCE_LIMIT` | Sources fetched per run. Default 5, permitted range 1–8. Daily runs are queued at or after 09:00 Israel time. A manual run can be queued once per hour. A source processed successfully is cached for seven days. |
| `RECRUITER_INTELLIGENCE_JOB_WATCH_SENDERS` | Comma-separated exact external Job Watch sender addresses. Default `noreply@tm.openai.com,noreply@openai.com`. Recognized reports sent by the OAuth mailbox to itself are also accepted. |

Use the same Google OAuth client and mailbox for reading and sending. Authorize `https://www.googleapis.com/auth/gmail.readonly` and `https://www.googleapis.com/auth/gmail.send` together. With the deployment's existing Google OAuth client and its registered redirect URI, obtain a new offline refresh token from the authorized mailbox, using Google's consent flow with both scopes, `access_type=offline` and `prompt=consent`. Put the new refresh token in the service's secret store and recreate/restart the app. Keep read permission when adding send. A read-only grant can still scan and draft. The Send action checks the actual grant and reports an actionable error if it cannot send. [Gmail send scopes](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send#authorization-scopes)

## Use and verify after deployment

1. Sign in as the configured owner and open **Recruiter Intelligence**. The directory can import existing contacts with usable emails from Recruitment Agencies and recruitment processes. Existing records stay in their original modules and are linked by normalized email. New source evidence is retained separately. Different addresses associated with the same public profile remain separate history records.
2. In **Discovery**, click **Scan Gmail – Last 12 Months** once. It queues inbox, archived, and Sent correspondence, including Job Watch, on the existing Gmail worker. Check processed, pending, and failed counts. A restart resumes the queue. After three unsuccessful attempts a message is retained as failed. The directory scan itself does not run historical company research or send notifications. Live tracking starts after this first scan finishes. Keep the Phase 1B historical recovery toggles unset when only contact discovery is intended.
3. Check **Discovery** for web contacts, growth sources and the daily action list. The discovery agent reads public sources within its limits and requires source-backed email addresses. Limited public evidence leaves unknown fields empty. Funding and expansion are growth signals and do not establish an opening. Indexed pages and locale coverage depend on the search providers.
4. In **Opportunities**, confirm that Job Watch rows contain the original links and any verification text supplied by the report. Markdown pipe headings, labeled reports, and plain-text company/title blocks are supported directly. Other layouts can use structured extraction if OpenAI is configured. Listings without a job-specific source URL are skipped. Link an existing recruitment process or create a saved opportunity explicitly. An exact matching process is reused. Creation does not submit an application.
5. In **Outreach**, upload a PDF or DOCX (8 MB maximum, 20 per owner), set a default, select a contact, and generate a draft. The draft uses the existing profile and basic correspondence history. The file itself remains private and is not sent to the model. Review the displayed recipient, subject, plain-text content and attachment. Removing the attachment sends without a file. Only **Send Email** makes one Gmail send request. A duplicate or uncertain send is never automatically repeated. Verify uncertain delivery in Gmail Sent. The live scan can reconcile it from the stable message identifier when Gmail preserves that header.
6. After deployment and OAuth authorization, verify the first actual send only when the owner chooses a real contact, approves the content and explicitly presses Send Email. Check Gmail Sent and the saved history for the same message. This branch has not sent any production mail.

### API

All routes below are relative to `/api/intelligence/recruiters`.

| Area | Routes |
| --- | --- |
| Directory | `GET/POST /contacts`, `POST /contacts/import-existing`, `GET/PATCH /contacts/:id`, `PATCH /contacts/:id/archive` |
| Discovery and daily activity | `GET /discovery`, `POST /discovery/gmail`, `POST /discovery/web` |
| Opportunities | `GET /opportunities`, `PATCH /opportunities/:id` |
| Draft and approved send | `POST /contacts/:id/draft`, `POST /contacts/:id/send` |
| CVs | `GET/POST /cvs`, `GET/DELETE /cvs/:id`, `PATCH /cvs/:id/default` |

## Outreach workspace

The overview shows database counts and links to the main actions. Use a row's **Compose** button to open an individual draft, or **Compose Bulk Outreach** to review selected contacts from multiple pages. **Upload CV** opens the private file manager from the overview or composer. **Regenerate Draft** asks for a new subject and message using the prior draft as context. An unsuccessful regeneration keeps the previous text.

Bulk review generates recipient-specific drafts with up to three concurrent requests. You may assign a common CV, override it per recipient, or exclude people. The final confirmation stores the approved recipient, subject, message and attachment choice in the private Intelligence database. Explicitly confirmed sends submit sequentially while the review is open. Closing or refreshing the page never resumes pending sends. The last operation can be viewed from Contacts, and pending messages can be cancelled. Only confirmed failures can be retried individually. Verify uncertain results in Gmail Sent. Retained message bodies are removed after accepted, uncertain or cancelled outcomes; a confirmed failed send retains the approved body for an explicit retry.

Deploy with the additive migration `RecruiterBulkOutreach1794100000000`. The default bulk limit is 20 recipients. Set `RECRUITER_BULK_OUTREACH_LIMIT` to an integer from 1 to 50 if needed. Existing Gmail OAuth and provider settings apply.

Additional owner-only routes under `/api/intelligence/recruiters`:

- `GET /overview` returns database counts and the bulk limit.
- `GET /contacts/page` returns filtered contacts and the total matching count. The existing `GET /contacts` array remains compatible.
- `POST /contacts/:id/draft` accepts optional `previousDraft` on regeneration.
- `POST /bulk` records explicit approval without sending. `GET /bulk/latest` and `GET /bulk/:id` return the saved results.
- `POST /bulk/:id/recipients/:contactId/send` explicitly submits one approved recipient. `POST /bulk/:id/cancel` cancels pending recipients.
