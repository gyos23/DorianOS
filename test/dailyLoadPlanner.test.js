import { describe, it, expect } from "vitest";
import { tagPriority, getTaskPriority, getTaskDuration, planDailyLoad } from "../src/utils/dailyLoadPlanner.js";

describe("tagPriority", () => {
  it("reads Dorian's lettered priority tags", () => {
    expect(tagPriority("PA-Top")).toBe(1);
    expect(tagPriority("PB-High")).toBe(2);
    expect(tagPriority("PC-Normal")).toBe(3);
    expect(tagPriority("PD-Low")).toBe(4);
  });

  it("ignores pillar tags that also start with P and a number", () => {
    expect(tagPriority("P1-Fortitude")).toBe(null);
    expect(tagPriority("P4-Forward")).toBe(null);
    expect(tagPriority("Projects")).toBe(null);
  });

  it("still reads bare P1..P4 tags", () => {
    expect(tagPriority("P1")).toBe(1);
    expect(tagPriority("p4")).toBe(4);
  });
});

describe("getTaskPriority", () => {
  it("is not fooled by a pillar tag", () => {
    expect(getTaskPriority({ name: "Networking batch", tags: ["P4-Forward"] })).toBe(3);
  });

  it("falls back to the Tasks plugin priority emoji", () => {
    expect(getTaskPriority({ name: "x", tags: ["P5-Freedom"], priority: "high" })).toBe(2);
  });

  it("gives flagged tasks a half-step boost", () => {
    expect(getTaskPriority({ name: "x", tags: ["PB-High"], flagged: true })).toBe(1.5);
  });
});

describe("getTaskDuration", () => {
  it("reads T-tier tags in both spellings", () => {
    expect(getTaskDuration({ tags: ["T3-High"] })).toBe(60);
    expect(getTaskDuration({ tags: ["T1. Low"] })).toBe(15);
  });

  it("uses estimatedMinutes, then defaults to 30", () => {
    expect(getTaskDuration({ tags: [], estimatedMinutes: 45 })).toBe(45);
    expect(getTaskDuration({ tags: [] })).toBe(30);
  });
});

describe("planDailyLoad", () => {
  const task = (id, minutes, tags = []) => ({ id, name: id, tags, estimatedMinutes: minutes });

  it("fits tasks into the window minus the buffer and overflows the rest", () => {
    // 9:00–11:00 with a 25% buffer leaves 90 minutes.
    const plan = planDailyLoad([task("a", 60, ["PA-Top"]), task("b", 30), task("c", 60)], {
      startHour: 9,
      endHour: 11,
      bufferPercent: 0.25,
    });
    expect(plan.stats.availableMinutes).toBe(90);
    expect(plan.scheduledTasks.map((s) => s.task.id)).toEqual(["a", "b"]);
    expect(plan.overflowTasks.map((o) => o.task.id)).toEqual(["c"]);
    expect(plan.scheduledTasks[0].startTime).toBe("09:00");
  });
});
