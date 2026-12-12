// A new user's starting document, with a small mock inbox and calendar so the full loop works before Google is connected.
import type { UserDoc } from "./types";

const at = (dayOffset: number, h: number, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

export function newUserDoc(id: string, inviteCode?: string): UserDoc {
  const now = new Date().toISOString();
  return {
    user: { id, createdAt: now, inviteCode, prefs: ["Keep emails short and polite", "No meetings before 10 AM"] },
    workflows: [],
    approvals: [],
    activity: [{ id: crypto.randomUUID(), at: now, kind: "system", message: "Welcome to yolo. Using a practice inbox and calendar until you connect Google." }],
    tasks: [],
    feedback: [],
    idempotency: {},
    mock: {
      inbox: [
        { id: "m1", threadId: "t1", from: "Prof. Mehta <mehta@college.edu>", subject: "Re: Report extension", snippet: "Sure, you can submit the revised report by Friday 5 PM. Please confirm.", date: at(0, 9, 12), important: true },
        { id: "m2", threadId: "t2", from: "Kite Labs HR <careers@kitelabs.example>", subject: "Design Intern: next steps", snippet: "Thanks for applying! Could you share your availability for a 30-min chat this week?", date: at(0, 11, 40), important: true },
        { id: "m3", threadId: "t3", from: "Riya <riya@example.com>", subject: "Hackathon team?", snippet: "Are we doing the hackathon on Saturday? Need to register by tonight.", date: at(-1, 20, 5), important: false },
        { id: "m5", threadId: "t5", from: "CodeNest Careers <jobs@codenest.example>", subject: "Frontend Intern: online assessment", snippet: "Thanks for applying! Please complete the coding assessment by Sunday.", date: at(-2, 16, 20), important: false },
        { id: "m4", threadId: "t4", from: "Newsletter <news@example.com>", subject: "This week in design", snippet: "10 tools you should try…", date: at(-1, 7), important: false },
      ],
      events: [
        { id: "e1", title: "DSA lab", start: at(0, 10), end: at(0, 11) },
        { id: "e2", title: "Call with Riya: hackathon", start: at(0, 14, 30), end: at(0, 15), attendees: ["riya@example.com"] },
        { id: "e3", title: "Dentist", start: at(1, 18, 30), end: at(1, 19, 15) },
        { id: "e5", title: "Project sync with Aman", start: at(-1, 16), end: at(-1, 16, 45), attendees: ["aman@example.com"] },
        { id: "e4", title: "Team sync", start: at(1, 18, 45), end: at(1, 19, 30), attendees: ["aman@example.com", "sara@example.com"] },
      ],
      drafts: [],
      sent: [],
    },
  };
}
