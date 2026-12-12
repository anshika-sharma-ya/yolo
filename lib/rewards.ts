// Points, daily streaks and badges for getting things done with yolo.
import type { UserDoc } from "./types";

export type Rewards = { points: number; streak: number; best: number; lastDay?: string; counts: Record<string, number>; badges: string[] };
type Event = "workflow" | "task" | "focus" | "email" | "tracker";

const POINTS: Record<Event, number> = { workflow: 10, task: 5, focus: 15, email: 5, tracker: 3 };

export const BADGES: { id: string; name: string; emoji: string; how: string; earned: (r: Rewards) => boolean }[] = [
  { id: "first", name: "First delegation", emoji: "🚀", how: "Finish your first workflow", earned: (r) => (r.counts.workflow ?? 0) >= 1 },
  { id: "streak3", name: "On a roll", emoji: "🔥", how: "3-day streak", earned: (r) => r.best >= 3 },
  { id: "streak7", name: "Week warrior", emoji: "🏆", how: "7-day streak", earned: (r) => r.best >= 7 },
  { id: "tasks10", name: "Closer", emoji: "✅", how: "Complete 10 tasks", earned: (r) => (r.counts.task ?? 0) >= 10 },
  { id: "focus5", name: "Deep focus", emoji: "🧠", how: "5 focus sessions", earned: (r) => (r.counts.focus ?? 0) >= 5 },
  { id: "mail10", name: "Inbox hero", emoji: "📬", how: "Send 10 emails with yolo", earned: (r) => (r.counts.email ?? 0) >= 10 },
  { id: "pts500", name: "Power user", emoji: "⚡", how: "Earn 500 points", earned: (r) => r.points >= 500 },
];

export const level = (points: number) => Math.floor(Math.sqrt(points / 25)) + 1; // 1 at 0, 2 at 25, 3 at 100, 4 at 225…

const dayOf = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: process.env.YOLO_TZ ?? "Asia/Kolkata" }); // YYYY-MM-DD in the user's zone

/** Adds points for something the user got done; keeps the streak; returns any badges earned just now. */
export function award(doc: UserDoc, event: Event, now = new Date()) {
  const r = (doc.rewards ??= { points: 0, streak: 0, best: 0, counts: {}, badges: [] });
  const today = dayOf(now);
  if (r.lastDay !== today) {
    const yesterday = dayOf(new Date(now.getTime() - 864e5));
    r.streak = r.lastDay === yesterday ? r.streak + 1 : 1;
    r.best = Math.max(r.best, r.streak);
    r.lastDay = today;
  }
  r.points += POINTS[event];
  r.counts[event] = (r.counts[event] ?? 0) + 1;
  const fresh = BADGES.filter((b) => !r.badges.includes(b.id) && b.earned(r));
  r.badges.push(...fresh.map((b) => b.id));
  return fresh;
}

/** Undo a task's points when it's un-ticked, so toggling can't farm points. */
export function unaward(doc: UserDoc, event: Event) {
  const r = doc.rewards;
  if (!r) return;
  r.points = Math.max(0, r.points - POINTS[event]);
  r.counts[event] = Math.max(0, (r.counts[event] ?? 0) - 1);
}
