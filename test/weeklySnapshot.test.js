import { describe, it, expect } from "vitest";
import { createRequire } from "module";
import { buildWeeklySnapshot, weekStartOf, isoWeekLabel, shiftKey } from "../src/utils/weeklySnapshot.js";

const require = createRequire(import.meta.url);
const vault = require("../obsidian-vault.js");

describe("noteHistory", () => {
  it("gives each task a pillar from its tag, its parent, or the note", () => {
    const note = [
      "# 🔴 1. Sell 300 Planners 📖",
      "- [x] Phase 2 #P5-Freedom 📅 2026-12-15 ✅ 2026-12-17",
      "    - [x] Send gift DMs ✅ 2026-12-18",
      "- [x] Book flights #P2-Family ✅ 2026-12-17",
      "- [ ] Untagged follow-up 📅 2026-12-10",
      "- [-] Dropped idea #P5-Freedom ❌ 2026-12-18",
    ].join("\n");
    const { project, tasks } = vault.noteHistory(note, "Tasks/Active/1. Sell 300 Planners.md");
    expect(project.pillar).toBe("freedom");
    expect(tasks.map((x) => [x.name, x.pillar, x.isParent])).toEqual([
      ["Phase 2", "freedom", true],
      ["Send gift DMs", "freedom", false],
      ["Book flights", "family", false],
      ["Untagged follow-up", "freedom", false],
      ["Dropped idea", "freedom", false],
    ]);
    expect(tasks[1].doneDate).toBe("2026-12-18");
    expect(tasks[4].cancelled).toBe(true);
  });

  it("uses a backlog note's file name as its pillar", () => {
    const { tasks } = vault.noteHistory("- [ ] Stretch", "Tasks/Backlog/Fortitude.md");
    expect(tasks[0].pillar).toBe("fortitude");
  });
});

describe("week helpers", () => {
  it("starts weeks on Sunday and labels them like the vault's weekly notes", () => {
    expect(weekStartOf("2026-12-19")).toBe("2026-12-13");
    expect(weekStartOf("2026-12-13")).toBe("2026-12-13");
    expect(isoWeekLabel("2026-12-13")).toBe("2026-W51");
    expect(isoWeekLabel("2026-12-27")).toBe("2026-W53");
  });
});

const task = (over) => ({
  id: over.name,
  pillar: "forward",
  done: false,
  cancelled: false,
  isParent: false,
  flagged: false,
  recurring: false,
  ...over,
});

describe("buildWeeklySnapshot", () => {
  const weekStart = "2026-12-13";
  const today = "2026-12-19";
  const tasks = [
    task({ name: "Apply A", done: true, doneDate: "2026-12-14" }),
    task({ name: "Apply B", done: true, doneDate: "2026-12-17" }),
    task({ name: "Old win", done: true, doneDate: "2026-12-01" }),
    task({ name: "Sold 40", pillar: "freedom", done: true, doneDate: "2026-12-18" }),
    task({ name: "Phase 2", pillar: "freedom", done: true, doneDate: "2026-12-17", isParent: true }),
    task({ name: "Gym plan", pillar: "fortitude", dueDate: "2026-12-30" }),
    task({ name: "Workout log", pillar: "fortitude", done: true, doneDate: "2026-11-20" }),
    task({ name: "Pay card", pillar: "finance", dueDate: "2026-12-05", flagged: true }),
  task({ name: "Budget check", pillar: "finance", done: true, doneDate: "2026-12-16" }),
    task({ name: "Late next week", pillar: "freedom", done: true, doneDate: "2026-12-22" }),
  ];
  const projects = [
    { id: "f", name: "Improve Financial Wealth", pillar: "finance", status: "active", isStale: true, daysSinceActivity: 20 },
  ];
  const priorities = [{ id: "p1", pillar: "forward", title: "Land Next Role", currentValue: 4, targetValue: 10, unit: "apps / wk" }];

  const snap = buildWeeklySnapshot({ tasks, projects, priorities, weekStart, today });

  it("counts leaf tasks finished this week and lists milestones separately", () => {
    expect(snap.done.map((x) => x.name)).toEqual(["Apply A", "Budget check", "Apply B", "Sold 40"]);
    expect(snap.milestones.map((x) => x.name)).toEqual(["Phase 2"]);
    expect(snap.isCurrent).toBe(true);
  });

  it("summarises each pillar", () => {
    const by = Object.fromEntries(snap.pillars.map((p) => [p.id, p]));
    expect(by.forward.done).toBe(2);
    expect(by.forward.priorities[0].title).toBe("Land Next Role");
    expect(by.fortitude.daysSinceDone).toBe(29);
    expect(by.finance.overdue).toBe(1);
    expect(by.finance.stalledProjects).toHaveLength(1);
    // "Late next week" was still open on Dec 19
    expect(by.freedom.open).toBe(1);
  });

  it("suggests the neglected pillar, the overdue task and the stalled project", () => {
    expect(snap.focus.map((f) => f.kind)).toEqual(["neglected", "overdue", "stalled"]);
    expect(snap.focus[0].task.name).toBe("Gym plan");
    expect(snap.focus[1].task.name).toBe("Pay card");
    expect(snap.focus[1].reason).toBe("14 days overdue, flagged");
  });

  it("does not suggest the same task twice", () => {
    const only = buildWeeklySnapshot({
      tasks: [task({ name: "Pay card", pillar: "finance", dueDate: "2026-12-05" })],
      weekStart,
      today,
    });
    expect(only.focus.map((f) => f.task.name)).toEqual(["Pay card"]);
  });

  it("looks back at a past week as it stood then", () => {
    const past = buildWeeklySnapshot({ tasks, projects, priorities, weekStart: shiftKey(weekStart, -14), today });
    expect(past.isCurrent).toBe(false);
    expect(past.asOf).toBe("2026-12-05");
    expect(past.done.map((x) => x.name)).toEqual(["Old win"]);
    expect(past.overdueCount).toBe(0);
  });

  it("works out stalled projects as of a past week, not from today's status", () => {
    const hist = [
      task({ name: "Plan", path: "P.md", pillar: "finance", done: true, doneDate: "2026-11-01" }),
      task({ name: "Next", path: "P.md", pillar: "finance", done: true, doneDate: "2026-12-10" }),
      task({ name: "Later", path: "P.md", pillar: "finance" }),
    ];
    const proj = [{ id: "P.md", path: "P.md", name: "P", pillar: "finance", status: "active", isStale: false }];
    const fin = (ws) => buildWeeklySnapshot({ tasks: hist, projects: proj, weekStart: ws, today }).pillars.find((p) => p.id === "finance");
    expect(fin("2026-11-22").stalledProjects.map((p) => [p.name, p.daysSinceActivity])).toEqual([["P", 27]]);
    expect(fin(weekStart).stalledProjects).toEqual([]);
  });

  it("judges past stalls by created dates too, and ignores someday items", () => {
    const proj = [{ id: "Q.md", path: "Q.md", name: "Q", pillar: "finance", status: "active" }];
    const fin = (hist) =>
      buildWeeklySnapshot({ tasks: hist, projects: proj, weekStart: "2026-11-22", today }).pillars.find((p) => p.id === "finance");
    const old = task({ name: "Old", path: "Q.md", pillar: "finance", createdDate: "2026-10-01" });
    expect(fin([old]).stalledProjects.map((p) => p.name)).toEqual(["Q"]);
    expect(fin([{ ...old, someday: true }]).stalledProjects).toEqual([]);
  });
});

describe("habits and someday items", () => {
  it("keeps them out of overdue, open and next-task suggestions", () => {
    const snap = buildWeeklySnapshot({
      tasks: [
        task({ name: "Meditate", pillar: "fortitude", dueDate: "2026-12-01", recurring: true, habit: true }),
        task({ name: "Learn guitar", pillar: "fortitude", someday: true }),
      ],
      weekStart: "2026-12-13",
      today: "2026-12-19",
    });
    const fort = snap.pillars.find((p) => p.id === "fortitude");
    expect(fort).toMatchObject({ open: 1, overdue: 0, nextTask: null });
    expect(snap.focus).toEqual([]);
  });
});
