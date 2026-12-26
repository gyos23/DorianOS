/**
 * Weekly life snapshot: what got done this week, where each pillar stands,
 * and what to focus on next. Pure functions over the bridge's /history feed
 * (every Obsidian task, done ones included, each tagged with a pillar).
 *
 * Weeks run Sunday to Saturday, like the planner and the vault's weekly notes.
 */

export const PILLAR_ORDER = ["fortitude", "family", "finance", "forward", "freedom"];
const STALE_DAYS = 7;
const AVG_WEEKS = 4;
const PROJECT_STALE_DAYS = 14;

// ─── Date helpers (local YYYY-MM-DD keys, no timezone drift) ─────────────────

function parseKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}

export function toKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function shiftKey(key, days) {
  const d = parseKey(key);
  d.setDate(d.getDate() + days);
  return toKey(d);
}

export function daysBetween(fromKey, toKeyStr) {
  return Math.round((parseKey(toKeyStr) - parseKey(fromKey)) / 86400000);
}

/** The Sunday that starts the week holding `key`. */
export function weekStartOf(key) {
  return shiftKey(key, -parseKey(key).getDay());
}

/** ISO week label like "2026-W51", matching the vault's weekly note names (the Sunday belongs to the week after). */
export function isoWeekLabel(weekStart) {
  const d = parseKey(shiftKey(weekStart, 1)); // the Monday
  const thursday = new Date(d);
  thursday.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const yearStart = new Date(thursday.getFullYear(), 0, 1, 12);
  const week = 1 + Math.round(((thursday - yearStart) / 86400000 - 3 + ((yearStart.getDay() + 6) % 7)) / 7);
  return `${thursday.getFullYear()}-W${String(week).padStart(2, "0")}`;
}

const inRange = (key, start, end) => !!key && key >= start && key <= end;

// ─── Snapshot ────────────────────────────────────────────────────────────────

/** Was this task open (not done or cancelled yet) at the end of `asOf`? */
function openAsOf(task, asOf) {
  if (task.done) return !!task.doneDate && task.doneDate > asOf;
  if (task.cancelled) return !!task.cancelledDate && task.cancelledDate > asOf;
  return !task.createdDate || task.createdDate <= asOf;
}

const dueOrder = (a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999");

function completedIn(tasks, start, end) {
  return tasks.filter((t) => t.done && !t.isParent && inRange(t.doneDate, start, end));
}

/**
 * @param {object} args
 * @param {Array}  args.tasks      /history tasks
 * @param {Array}  args.projects   /history projects (with pillar, isStale, status)
 * @param {Array}  args.priorities DorianOS priorities (pillar, title, currentValue, targetValue, unit)
 * @param {string} args.weekStart  Sunday key of the week to show
 * @param {string} args.today      today's key
 */
export function buildWeeklySnapshot({ tasks = [], projects = [], priorities = [], weekStart, today }) {
  const start = weekStart;
  const end = shiftKey(start, 6);
  const asOf = today < end ? today : end;
  const isCurrent = today >= start && today <= end;

  const done = completedIn(tasks, start, end).sort((a, b) => a.doneDate.localeCompare(b.doneDate));
  const milestones = tasks.filter((t) => t.done && t.isParent && inRange(t.doneDate, start, end));

  const prevCounts = [];
  for (let i = 1; i <= AVG_WEEKS; i++) {
    const s = shiftKey(start, -7 * i);
    prevCounts.push(completedIn(tasks, s, shiftKey(s, 6)).length);
  }
  const avgDone = prevCounts.reduce((a, b) => a + b, 0) / AVG_WEEKS;

  const open = tasks.filter((t) => !t.isParent && !t.someday && openAsOf(t, asOf));
  const overdue = open.filter((t) => t.dueDate && t.dueDate < asOf && !t.habit && !t.recurring);

  const pillarIds = [...PILLAR_ORDER];
  if (tasks.some((t) => !t.pillar)) pillarIds.push("other");
  const pillarOf = (t) => t.pillar || "other";

  const pillars = pillarIds.map((id) => {
    const all = tasks.filter((t) => pillarOf(t) === id);
    const doneHere = done.filter((t) => pillarOf(t) === id);
    const prevHere = [];
    for (let i = 1; i <= AVG_WEEKS; i++) {
      const s = shiftKey(start, -7 * i);
      prevHere.push(completedIn(all, s, shiftKey(s, 6)).length);
    }
    const doneDates = all
      .filter((t) => t.done && !t.isParent && t.doneDate && t.doneDate <= asOf)
      .map((t) => t.doneDate)
      .sort();
    const lastDone = doneDates.length ? doneDates[doneDates.length - 1] : null;
    const openHere = open.filter((t) => pillarOf(t) === id).sort(dueOrder);
    return {
      id,
      done: doneHere.length,
      avgDone: prevHere.reduce((a, b) => a + b, 0) / AVG_WEEKS,
      open: openHere.length,
      overdue: overdue.filter((t) => pillarOf(t) === id).length,
      lastDone,
      daysSinceDone: lastDone ? daysBetween(lastDone, asOf) : null,
      nextTask: openHere.find((t) => !t.recurring && !t.habit) || null,
      stalledProjects: stalledAsOf(projects, tasks, asOf, isCurrent).filter((p) => (p.pillar || "other") === id),
      priorities: priorities.filter((p) => p.pillar === id && p.status !== "dropped"),
      doneTasks: doneHere,
    };
  });

  const focus = buildFocus({ pillars, overdue, asOf });

  return {
    weekStart: start,
    weekEnd: end,
    weekLabel: isoWeekLabel(start),
    isCurrent,
    asOf,
    done,
    milestones,
    doneCount: done.length,
    avgDone,
    prevCounts,
    openCount: open.length,
    overdueCount: overdue.length,
    pillars,
    focus,
  };
}

/**
 * Active projects that had stalled by `asOf`. For the current week, trust the
 * bridge's live isStale (it also sees note edits). For a past week, rebuild it
 * from task history: open work then, and no task finished in the 14 days before.
 */
function stalledAsOf(projects, tasks, asOf, isCurrent) {
  const active = projects.filter((p) => p.status === "active");
  if (isCurrent) return active.filter((p) => p.isStale || p.stale);
  return active
    .map((p) => {
      const mine = tasks.filter((t) => t.path === p.path && !t.isParent && !t.someday);
      if (!mine.some((t) => openAsOf(t, asOf))) return null;
      // Last sign of activity: a finished task, else the newest created date.
      const activity = mine
        .flatMap((t) => [t.done && t.doneDate, t.createdDate])
        .filter((d) => d && d <= asOf)
        .sort();
      if (!activity.length) return null; // no history to judge from
      const daysSinceActivity = daysBetween(activity[activity.length - 1], asOf);
      return daysSinceActivity >= PROJECT_STALE_DAYS ? { ...p, isStale: true, daysSinceActivity } : null;
    })
    .filter(Boolean);
}

/** Up to three plain-language suggestions for next week, most important first. */
export function buildFocus({ pillars, overdue, asOf }) {
  const focus = [];
  const used = new Set();
  const add = (item) => {
    if (item.task && used.has(item.task.id)) return;
    if (item.task) used.add(item.task.id);
    focus.push(item);
  };

  // 1. The pillar that has gone longest without a finished task, if it has work waiting.
  const real = pillars.filter((p) => p.id !== "other" && p.open > 0);
  const neglected = real
    .filter((p) => p.daysSinceDone === null || p.daysSinceDone >= STALE_DAYS)
    .sort((a, b) => (b.daysSinceDone ?? Infinity) - (a.daysSinceDone ?? Infinity))[0];
  if (neglected && neglected.nextTask) {
    add({
      kind: "neglected",
      pillar: neglected.id,
      task: neglected.nextTask,
      reason:
        neglected.daysSinceDone === null
          ? "No task finished in this pillar yet"
          : `Nothing finished here in ${neglected.daysSinceDone} days`,
    });
  }

  // 2. The most overdue task, flagged ones first.
  const worst = [...overdue]
    .sort((a, b) => {
      if (a.flagged !== b.flagged) return a.flagged ? -1 : 1;
      return a.dueDate.localeCompare(b.dueDate);
    })
    .find((t) => !used.has(t.id));
  if (worst) {
    add({
      kind: "overdue",
      pillar: worst.pillar || "other",
      task: worst,
      reason: `${daysBetween(worst.dueDate, asOf)} days overdue${worst.flagged ? ", flagged" : ""}`,
    });
  }

  // 3. A stalled active project: restart it with its next task.
  for (const p of pillars) {
    if (focus.length >= 3) break;
    const proj = p.stalledProjects[0];
    if (!proj) continue;
    add({
      kind: "stalled",
      pillar: p.id,
      project: proj,
      task: null,
      reason: `${proj.name} has had no activity for ${proj.daysSinceActivity} days`,
    });
  }

  // 4. Fill any gap with the pillar that slipped most against its own average.
  if (focus.length < 3) {
    const slipped = pillars
      .filter((p) => p.id !== "other" && p.avgDone >= 0.5 && p.done < p.avgDone && p.nextTask && !used.has(p.nextTask.id))
      .sort((a, b) => b.avgDone - b.done - (a.avgDone - a.done))[0];
    if (slipped) {
      add({
        kind: "slipped",
        pillar: slipped.id,
        task: slipped.nextTask,
        reason: `${slipped.done} done vs your usual ${slipped.avgDone.toFixed(1)}`,
      });
    }
  }

  return focus.slice(0, 3);
}
