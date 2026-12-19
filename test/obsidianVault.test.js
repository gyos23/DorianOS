import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const vault = require("../obsidian-vault.js");

describe("parseTaskLine", () => {
  it("reads Tasks plugin dates, tags, priority, time and duration", () => {
    const t = vault.parseTaskLine(
      "- [ ] Update Bio ⏰07:00 (30m) #PC-Normal #P1-Fortitude 🔼 🔁 every 2 weeks on Sunday 📅 2026-12-20 ^cf-3b7d"
    );
    expect(t).toMatchObject({
      name: "Update Bio (30m)",
      tags: ["PC-Normal", "P1-Fortitude"],
      priority: "medium",
      recurrence: "every 2 weeks on Sunday",
      dueDate: "2026-12-20",
      time: "07:00",
      estimatedMinutes: 30,
      blockId: "cf-3b7d",
      done: false,
    });
  });

  it("keeps a leading 🔁 in the name and reads the real recurrence", () => {
    const t = vault.parseTaskLine("- [ ] 🔁 Publish newsletter ⏫ 🔁 every month 📅 2027-01-03");
    expect(t.name).toBe("🔁 Publish newsletter");
    expect(t.recurrence).toBe("every month");
  });

  it("knows done and cancelled tasks", () => {
    expect(vault.parseTaskLine("- [x] Wix refund 📅 2026-11-14 ✅ 2026-11-19")).toMatchObject({ done: true, doneDate: "2026-11-19" });
    expect(vault.parseTaskLine("- [-] Gate Check ❌ 2026-12-05").cancelled).toBe(true);
    expect(vault.parseTaskLine("Just a paragraph")).toBe(null);
  });
});

describe("applyChange", () => {
  const line = "    - [ ] Remove banner #PA-Top #P5-Freedom 🔺 📅 2027-01-01 ^cf-banner";

  it("time-blocks with ⏳ and ⏰ and leaves the due date alone", () => {
    expect(vault.applyChange(line, { scheduledDate: "2026-12-19", time: "09:30" }, "2026-12-19")).toBe(
      "    - [ ] Remove banner ⏰09:30 #PA-Top #P5-Freedom 🔺 📅 2027-01-01 ⏳ 2026-12-19 ^cf-banner"
    );
  });

  it("moves the due date and unflags without touching indentation", () => {
    expect(vault.applyChange(line, { newDate: "2026-12-22", flagged: false })).toBe(
      "    - [ ] Remove banner #P5-Freedom 🔺 📅 2026-12-22 ^cf-banner"
    );
  });

  it("completes a task with today's date", () => {
    expect(vault.applyChange("- [ ] Call bank", { complete: true }, "2026-12-19")).toBe("- [x] Call bank ✅ 2026-12-19");
  });

  it("refuses to complete a recurring task", () => {
    expect(() => vault.applyChange("- [ ] Habit 🔁 every day 📅 2026-12-19", { complete: true })).toThrow(/Recurring/);
  });
});

describe("vault files", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vault-"));
    fs.mkdirSync(path.join(dir, "Tasks/Active"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "Tasks/Active/2. Land Next Role.md"),
      [
        "---",
        "status: active",
        "---",
        "# ⚪️2. Land Next Role ▶️",
        "```tasks",
        "- [ ] not a real task inside a query block",
        "```",
        "- [ ] Phase 1",
        "    - [ ] Send 5 applications #PA-Top 📅 2026-12-20",
        "    - [x] Update CV ✅ 2026-12-18",
        "",
      ].join("\n")
    );
    fs.writeFileSync(path.join(dir, "Tasks/Inbox.md"), "# Inbox\n- [ ] Loose idea\n");
  });

  it("returns open leaf tasks and project stats", () => {
    const { tasks, projects } = vault.readVault(dir, new Date("2026-12-19T12:00:00"));
    expect(tasks.map((t) => t.name).sort()).toEqual(["Loose idea", "Send 5 applications"]);
    const apps = tasks.find((t) => t.name === "Send 5 applications");
    expect(apps).toMatchObject({ project: "⚪️2. Land Next Role ▶️", flagged: true, dueDate: "2026-12-20" });
    expect(tasks.find((t) => t.name === "Loose idea").project).toBe("📥 Inbox");
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ name: "⚪️2. Land Next Role ▶️", totalTasks: 3, completedTasks: 1 });
  });

  it("writes a batch of changes back to the right lines", () => {
    const { tasks } = vault.readVault(dir);
    const apps = tasks.find((t) => t.name === "Send 5 applications");
    vault.updateTasks(dir, [{ id: apps.id, name: apps.name, newDate: "2026-12-23" }]);
    const content = fs.readFileSync(path.join(dir, "Tasks/Active/2. Land Next Role.md"), "utf8");
    expect(content).toContain("    - [ ] Send 5 applications #PA-Top 📅 2026-12-23");
  });

  it("adds new tasks to the matching project note or the inbox", () => {
    const t = vault.createTask(dir, { name: "Follow up with recruiter", project: "Land Next Role", flagged: true });
    expect(t.project).toBe("⚪️2. Land Next Role ▶️");
    vault.createTask(dir, { name: "Random thought", dueDate: "2026-12-21" });
    expect(fs.readFileSync(path.join(dir, "Tasks/Inbox.md"), "utf8")).toContain("- [ ] Random thought 📅 2026-12-21");
  });

  it("edits the right task after lines shift, and refuses when it can't tell", () => {
    const file = path.join(dir, "Tasks/Inbox.md");
    const { tasks } = vault.readVault(dir);
    const idea = tasks.find((t) => t.name === "Loose idea");
    // A new line lands above the task after the list was read.
    fs.writeFileSync(file, "# Inbox\n- [ ] Something new\n- [ ] Loose idea\n");
    vault.updateTasks(dir, [{ id: idea.id, complete: true }], "2026-12-19");
    expect(fs.readFileSync(file, "utf8")).toBe("# Inbox\n- [ ] Something new\n- [x] Loose idea ✅ 2026-12-19\n");
    // An old-style id with no name hash is refused instead of guessing.
    expect(() => vault.updateTasks(dir, [{ id: "Tasks/Inbox.md#L2", complete: true }])).toThrow(/not found/);
  });

  it("matches block ids exactly, not by prefix", () => {
    const file = path.join(dir, "Tasks/Inbox.md");
    fs.writeFileSync(file, "# Inbox\n- [ ] Long one ^cf-ab12\n- [ ] Short one ^cf-ab\n");
    vault.updateTasks(dir, [{ id: "Tasks/Inbox.md#^cf-ab", newDate: "2026-12-20" }]);
    expect(fs.readFileSync(file, "utf8")).toBe("# Inbox\n- [ ] Long one ^cf-ab12\n- [ ] Short one 📅 2026-12-20 ^cf-ab\n");
  });

  it("will not write outside the vault", () => {
    expect(() => vault.updateTasks(dir, [{ id: "../evil.md#L1", newDate: "2026-12-20" }])).toThrow(/outside the vault/);
  });
});
