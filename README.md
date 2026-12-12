# yolo

Your AI personal execution agent: give it a task, review the plan, approve important actions, see real progress. Built from the LifeOS blueprint.

## Run it

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # engine + Google client self-checks
```

Works with no setup in **practice mode**: a practice inbox and calendar, and built-in plans for the signature workflows. To let Claude plan any request, copy `.env.example` to `.env.local` and add `ANTHROPIC_API_KEY` (or run `ant auth login`).

### Connect real Gmail + Calendar

1. In Google Cloud console, enable the **Gmail API** and **Google Calendar API**.
2. Create an OAuth client (type: Web) with redirect URI `http://localhost:3000/api/google/callback` (and your deployed URL's equivalent).
3. While the OAuth consent screen is in Testing, add yourself (and beta users) as test users.
4. Put `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `YOLO_SECRET` (`openssl rand -base64 32`) in `.env.local`, then open **Me → Connect Google**.

### Private beta

- **Storage:** set `DATABASE_URL` to a Neon connection string. The `yolo_users` table is created automatically.
- **Invites:** set `YOLO_INVITE_CODES=code1,code2`. New visitors see an invite screen; existing users are unaffected.
- **Feedback:** testers rate yolo under **Me**. Read it all with `curl -H "x-admin-key: $YOLO_ADMIN_KEY" <url>/api/admin/feedback`.
- **Background follow-ups:** on Vercel, set `CRON_SECRET`; `vercel.json` runs the check daily at 09:00 IST (Hobby plans allow one cron run a day).
- **Their data:** testers can download or delete everything from **Me → Your data**. Delete also revokes Google access.

## How it works

| Piece | File |
|---|---|
| Tools the agent may use, each with a risk level | `lib/tools.ts` |
| Request → structured plan (Claude, or offline templates) | `lib/planner.ts`, `lib/workflows.ts` |
| Workflow state machine + approvals + activity log | `lib/engine.ts` |
| Google OAuth, encrypted tokens, Gmail + Calendar REST calls | `lib/google.ts` |
| Application tracker, AI email writer, daily brief | `lib/features.ts` |
| Claude calls (planner, writer, brief, tracker) | `lib/ai.ts` |
| Per-user storage (Neon Postgres, or JSON files in `.data/`) | `lib/store.ts` |
| API routes | `app/api/*` |
| App UI (phone first, sidebar on laptop) | `app/page.tsx`, `app/globals.css` |

Policy: reading and drafting run automatically. Sending email and changing the calendar always wait for your approval, and the engine enforces it, not the model.

Reliability: every send and calendar change is checked with the provider afterwards. Failures that can't have taken effect (429s, or any transient error on a read or calendar write) are retried with backoff; a send that may have gone through is never retried automatically. Calendar creates use a step-derived event id, so a retry can't double-book. Sends can carry a follow-up: yolo watches for the reply and flags it when it's overdue.

## Blueprint phases
- [x] Phase 0: discovery interview guide (`docs/discovery/interview-guide.md`)
- [x] Phase 1: agent foundation (chat, structured plans, workflow state, logs, mock tools)
- [x] Phase 2: Gmail + Google Calendar
- [x] Phase 3: reliable execution (verification, retries, follow-ups)
- [x] Phase 4: private beta (invite codes, feedback, export/delete, Neon Postgres, background follow-up checks)
- [x] Phase 5: expansion (application tracker, meeting follow-ups, daily brief, AI email writer, nudges)
