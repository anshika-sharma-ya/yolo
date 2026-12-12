# yolo

Your AI personal execution agent: give it a task, review the plan, approve important actions, see real progress. Built from the LifeOS blueprint.

## Run it

```bash
npm install
npm run dev        # http://localhost:3000
```

Works with no setup in **practice mode**: a practice inbox and calendar, and built-in plans for the signature workflows. To let Claude plan any request, copy `.env.example` to `.env.local` and add `ANTHROPIC_API_KEY` (or run `ant auth login`).

## How it works

| Piece | File |
|---|---|
| Tools the agent may use, each with a risk level | `lib/tools.ts` |
| Request → structured plan (Claude, or offline templates) | `lib/planner.ts`, `lib/workflows.ts` |
| Workflow state machine + approvals + activity log | `lib/engine.ts` |
| Per-user storage (JSON files in `.data/`) | `lib/store.ts` |
| API routes | `app/api/*` |
| App UI (phone first, sidebar on laptop) | `app/page.tsx`, `app/globals.css` |

Policy: reading and drafting run automatically. Sending email and changing the calendar always wait for your approval, and the engine enforces it, not the model.

## Blueprint phases
- [x] Phase 0: discovery interview guide (`docs/discovery/interview-guide.md`)
- [x] Phase 1: agent foundation (chat, structured plans, workflow state, logs, mock tools)
- [ ] Phase 2: Gmail + Google Calendar
- [ ] Phase 3: reliable execution (verification, retries, follow-ups)
- [ ] Phase 4: private beta
- [ ] Phase 5: expansion
