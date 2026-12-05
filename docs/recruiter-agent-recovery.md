# Recruiter agent deployment and recovery

## Cut over Gmail polling

1. Build the release from the reviewed PR with `docker build -t lidajobseek:recruiter-recovery .`. Use the existing deployment mechanism, environment, volumes, application DB and separate Intelligence DB. Deploy initially with `RECRUITER_GMAIL_POLLING_ENABLED=false` and both recovery settings unset. Startup creates two empty tables and an index in the configured Intelligence schema. It does not rewrite mail, reports, actions, handoffs, or cache rows. The existing database role needs its usual permissions to run TypeORM migrations and use the new tables.
2. Verify the deployed application with `curl -fsS "$APP_URL/api/health"` and confirm `recruiter-gmail-polling-configured` reports `enabled: false` in application logs. Check that `GmailDiscovery1793900000000` is in the Intelligence migration ledger and the signed-in owner can open `/intelligence`.
3. Check for the standalone `job-agent-details` service on every host where it was deployed. For Docker use `docker ps --format '{{.Names}} {{.Image}} {{.Status}}'`. For systemd use `systemctl is-active "$OLD_AGENT_SERVICE"`. If it is running, stop it with the owning deployment mechanism and turn off any automatic redeployment or restart. Verify it stays stopped. If worker ownership is uncertain, keep LidaJobSeek polling disabled until you can confirm the old worker is off. Use a single polling deployment. Replicas sharing the same Intelligence database also contend on a PostgreSQL worker lock, which does not cover the standalone worker or a second database.
4. Configure `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REFRESH_TOKEN` from the same OAuth client and the intended user's Gmail grant. The Gmail API must be enabled, and discovery needs a scope allowing Gmail search and full message reads such as `https://www.googleapis.com/auth/gmail.readonly`. For the default OpenAI decision, set `OPENAI_API_KEY`. For default QUICK research set `DEEPSEEK_API_KEY`, `TAVILY_API_KEY` and `FIRECRAWL_API_KEY`. Existing explicit provider/model overrides stay supported. To notify the owner, configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `RECRUITER_NOTIFICATION_FROM` and `RECRUITER_NOTIFICATION_TO`, plus both SMTP credentials if authentication is required. Set `APP_BASE_URL` to the deployed origin (or the existing Intelligence page URL) and set `INTELLIGENCE_ALLOWED_EMAIL` to the application owner's login email.
5. Verify the Gmail grant while polling is still disabled. Run the following inside the deployed backend directory, with the same service environment and the same selected env file as the app. The command performs one read-only search and prints a count or sanitized failure. It does not enqueue any email.

```sh
node --env-file-if-exists=.env - <<'NODE'
const { google } = require('googleapis');
const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = process.env;
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) {
  console.error('Gmail OAuth settings are missing');
  process.exitCode = 1;
} else {
  const auth = new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET);
  auth.setCredentials({ refresh_token: GOOGLE_REFRESH_TOKEN });
  const gmail = google.gmail({ version: 'v1', auth });
  gmail.users.messages.list({
    userId: 'me', q: 'newer_than:1d', maxResults: 1, includeSpamTrash: false,
  }, { timeout: 15000 }).then(({ data }) => {
    console.log({ gmailSearch: 'ok', messagesOnPage: data.messages?.length ?? 0 });
  }, (error) => {
    const oauth = error.response?.data?.error;
    console.error({
      gmailSearch: 'failed',
      status: error.response?.status ?? error.status,
      oauth: ['invalid_grant', 'invalid_client', 'invalid_scope'].includes(oauth) ? oauth : undefined,
    });
    process.exitCode = 1;
  });
}
NODE
```

6. Once the old worker is confirmed stopped, set `RECRUITER_GMAIL_POLLING_ENABLED=true` in the LidaJobSeek service's effective environment and recreate/restart that service through the existing deployment mechanism. An environment change in a Compose file or Compose service env file requires recreating the container, for example `docker compose up -d --force-recreate "$APP_SERVICE"` where that service is defined. For systemd, update its actual environment file and use `systemctl restart "$APP_SERVICE"`. Keep the recovery settings unset for normal activation. The first live scan covers one hour. Later scans overlap five minutes and catch up at most 72 hours automatically after a downtime. Archived incoming mail is included. Sent, draft, spam and trash mail are excluded.

## Verify actual incoming mail

- Verify `enabled: true` and a `recruiter-gmail-discovery-page` event with a fresh `lastSuccessfulGmailConnection`. Use `docker logs --since 15m "$APP_CONTAINER"` or `journalctl -u "$APP_SERVICE" --since '15 minutes ago'` on the host. Review only event names, counts, statuses, and relevant IDs in logs shared outside the host.
- Wait for a naturally arriving recruiter message. For a concrete first outreach, correlate the same Gmail message ID across the audit and decision log. Confirm that a `QUICK` action finishes and its report or reused report is visible in Company History. This route sends no handoff email.
- For a naturally arriving interview invitation or scheduling request, confirm a `FULL` decision and a pending handoff. If QUICK fails, look for `recruiter-quick-research-failed` followed by `research-handoff-created` with `preliminaryResearchAvailable: false`. The handoff should still contain the manual prompt, with missing preliminary context explicitly noted.
- With SMTP configured, check that the application owner receives the handoff-ready notice. SMTP acceptance and receipt in the actual mailbox are separate checks. Open the link while signed out, sign in as the owner, and confirm the requested handoff opens. Old root links with `?handoff=` should also work. The worker does not reply to recruiters.
- A failed message fetch should emit `recruiter-gmail-message-fetch-failed` with an attempt and safe error metadata while subsequent IDs continue. Look for `recruiter-decision-failed` for provider/classification failures, `recruiter-audit-retry-started` for durable audit retries, and `research-handoff-notification-failed` for SMTP failures.

## Recover a historical range only after approval

1. Leave polling enabled on the sole worker. Set both `RECRUITER_GMAIL_RECOVERY_FROM` and `RECRUITER_GMAIL_RECOVERY_TO` to approved UTC dates or second-precision UTC timestamps. Example: `2026-11-25T08:00:00Z` and `2026-11-25T12:00:00Z`. Use a past range no longer than seven days. Recreate/restart the service as for normal activation. This uses the normal routing and can incur AI/API costs or produce handoff notices for the owner.
2. The worker reads at most one recovery page per poll and stops after ten pages of up to 50 IDs for that range. New and recovery mail share a bounded retrieval queue and normal processing rate. Durable audit IDs are skipped, including terminally processed records. A Gmail fetch failure can retry up to five times with backoff. Terminal fetch failures are retained for inspection and a distinct approved recovery range can queue them again. The same completed recovery range is not automatically replayed after a restart.
3. When the recovery stream logs `finished: true`, Gmail listing for the range is done and queued work can still be draining. Check `recruiter_gmail_retrieval` with read-only SQL for pending/exhausted retrievals and the audit/action records for outcomes. If `recruiter-gmail-recovery-page-limit` appears, split the approved range into shorter intervals to cover the rest. Clear both recovery variables after the run and recreate/restart. Leave routine polling enabled.
4. To pause the new worker, set `RECRUITER_GMAIL_POLLING_ENABLED=false` and recreate/restart it. Confirm the disabled log before starting any other poller. Checkpoints and pending records remain available for a later activation.
