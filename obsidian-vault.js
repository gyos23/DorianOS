/**
 * Dorian OS — Obsidian vault task source
 *
 * Reads and edits tasks written in the Obsidian Tasks plugin format, so the
 * bridge can serve the same /tasks and /projects data it used to get from
 * OmniFocus. Pure parsing/editing helpers are exported for tests; the
 * fs-based helpers at the bottom are what of-bridge.js calls.
 *
 * Vault layout this expects (configurable via TASKS_DIR):
 *   Tasks/Active/*.md    one note per active project (frontmatter status/due)
 *   Tasks/Backlog/*.md   one note per pillar backlog
 *   Tasks/Inbox.md       new tasks with no project land here
 *   Tasks/*.md           anything else with task lines (e.g. Daily Habits)
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const TASKS_DIR = "Tasks";
const INBOX_NOTE = "Tasks/Inbox.md";
const HABITS_NOTE = "Tasks/Daily Habits.md";
const FLAG_TAG = "PA-Top";
const SKIP_DIRS = new Set(["_scripts", "Templates", ".obsidian", ".trash"]);

const TASK_RE = /^(\s*)[-*+] \[(.)\] (.*)$/;
const DATE_FIELDS = {
  "📅": "dueDate",
  "⏳": "scheduledDate",
  "🛫": "startDate",
  "✅": "doneDate",
  "❌": "cancelledDate",
  "➕": "createdDate",
};
const PRIORITY_EMOJI = { "🔺": "highest", "⏫": "high", "🔼": "medium", "🔽": "low", "⏬": "lowest" };
// Everything from the first Tasks plugin signifier onwards is metadata, not description.
const SIGNIFIER_SPLIT = /\s(?=[📅⏳🛫✅❌➕🔁🔺⏫🔼🔽⏬]|\^[\w-]+\s*$)/u;

// ─── Line parsing ─────────────────────────────────────────────────────────────

function parseTaskLine(line) {
  const m = line.match(TASK_RE);
  if (!m) return null;
  const [, indent, status, body] = m;

  const blockMatch = body.match(/\s\^([\w-]+)\s*$/);
  const blockId = blockMatch ? blockMatch[1] : null;

  const dates = {};
  for (const [emoji, field] of Object.entries(DATE_FIELDS)) {
    const dm = body.match(new RegExp(`${emoji}\\uFE0F? ?(\\d{4}-\\d{2}-\\d{2})`, "u"));
    dates[field] = dm ? dm[1] : null;
  }

  // Use the last 🔁: a name may itself start with one ("🔁 Publish newsletter").
  const recurrenceMatches = [...body.matchAll(/🔁\s*([^📅⏳🛫✅❌➕🔺⏫🔼🔽⏬^#]+)/gu)];
  const recurrenceMatch = recurrenceMatches.find((r) => r.index > 0) || null;
  const recurrence = recurrenceMatch ? recurrenceMatch[1].trim() : null;

  let priority = null;
  for (const [emoji, label] of Object.entries(PRIORITY_EMOJI)) {
    if (body.includes(emoji)) { priority = label; break; }
  }

  const tags = [...body.matchAll(/(?:^|\s)#([\w/-]+)/gu)].map((t) => t[1]);

  const timeMatch = body.match(/⏰\s?(\d{1,2}:\d{2})/u);
  const minutesMatch = body.match(/\((\d+)\s?m(?:in)?\)/i);
  const hoursMatch = body.match(/\((\d+(?:\.\d+)?)\s?h\)/i);
  let estimatedMinutes = null;
  if (minutesMatch) estimatedMinutes = parseInt(minutesMatch[1], 10);
  else if (hoursMatch) estimatedMinutes = Math.round(parseFloat(hoursMatch[1]) * 60);

  const description = body.split(SIGNIFIER_SPLIT)[0];
  const name = description
    .replace(/(?:^|\s)#[\w/-]+/gu, " ")
    .replace(/⏰\s?\d{1,2}:\d{2}/u, " ")
    .replace(/\s+/g, " ")
    .trim();

  return {
    indent: indent.length,
    status,
    done: status === "x" || status === "X",
    cancelled: status === "-",
    name,
    tags,
    priority,
    recurrence,
    blockId,
    time: timeMatch ? timeMatch[1].padStart(5, "0") : null,
    estimatedMinutes,
    ...dates,
  };
}

function parseFrontmatter(content) {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].trim();
  }
  return fm;
}

/** Parse one note into its project info and task lines (code blocks skipped). */
function parseNote(content, relPath) {
  const fm = parseFrontmatter(content);
  const h1 = content.match(/^# (.+)$/m);
  const projectName = (h1 ? h1[1] : path.basename(relPath, ".md")).trim();

  const tasks = [];
  let inFence = false;
  const lines = content.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
    if (inFence) return;
    const t = parseTaskLine(line);
    if (!t) return;
    tasks.push({
      ...t,
      line: i + 1,
      id: taskId(relPath, t.blockId, i + 1, t.name),
      project: relPath === INBOX_NOTE ? "📥 Inbox" : projectName,
      path: relPath,
    });
  });

  return {
    project: {
      id: relPath,
      name: projectName,
      path: relPath,
      status: fm.status || (relPath.includes("/Backlog/") ? "backlog" : "active"),
      dueDate: fm.due || null,
    },
    tasks,
  };
}

// Tasks without a ^block-id are referenced by line number plus a short hash of
// the task's name, so an edit that shifts lines can't hit a different task.
function nameHash(name) {
  return crypto.createHash("sha1").update(name || "").digest("hex").slice(0, 8);
}

function taskId(relPath, blockId, lineNo, name) {
  return blockId ? `${relPath}#^${blockId}` : `${relPath}#L${lineNo}:${nameHash(name)}`;
}

function splitTaskId(id) {
  const i = id.lastIndexOf("#");
  if (i < 0) return null;
  const relPath = id.slice(0, i);
  const ref = id.slice(i + 1);
  if (ref.startsWith("^")) return { relPath, blockId: ref.slice(1) };
  const lm = ref.match(/^L(\d+)(?::([0-9a-f]{8}))?$/);
  if (lm) return { relPath, lineNo: parseInt(lm[1], 10), hash: lm[2] || null };
  return null;
}

// ─── Line editing ─────────────────────────────────────────────────────────────

function setDateField(line, emoji, date) {
  const re = new RegExp(`\\s?${emoji}\\uFE0F? ?\\d{4}-\\d{2}-\\d{2}`, "u");
  const without = line.replace(re, "");
  if (!date) return without;
  return insertBeforeBlockId(without, `${emoji} ${date}`);
}

function insertBeforeBlockId(line, token) {
  const bm = line.match(/^(.*?)(\s\^[\w-]+\s*)$/);
  if (bm) return `${bm[1].replace(/\s+$/, "")} ${token}${bm[2]}`;
  return `${line.replace(/\s+$/, "")} ${token}`;
}

/** Put ⏰HH:MM right after the description, where Dorian's reminder script reads it. */
function setTime(line, time) {
  const without = line.replace(/\s?⏰\s?\d{1,2}:\d{2}/u, "");
  if (!time) return without;
  const m = without.match(TASK_RE);
  const body = m[3];
  const description = body.split(SIGNIFIER_SPLIT)[0];
  const descNoTags = description.replace(/(\s#[\w/-]+)+\s*$/u, "");
  const rest = body.slice(descNoTags.length);
  return `${m[1]}- [${m[2]}] ${descNoTags.replace(/\s+$/, "")} ⏰${time}${rest}`;
}

function setTag(line, tag, on) {
  const has = new RegExp(`\\s#${tag}(?=\\s|$)`, "u");
  if (!on) return line.replace(has, "");
  if (has.test(line)) return line;
  const m = line.match(TASK_RE);
  const body = m[3];
  const description = body.split(SIGNIFIER_SPLIT)[0];
  const rest = body.slice(description.length);
  return `${m[1]}- [${m[2]}] ${description.replace(/\s+$/, "")} #${tag}${rest}`;
}

function completeLine(line, today) {
  const done = line.replace(/^(\s*[-*+] )\[.\]/, "$1[x]");
  return setDateField(done, "✅", today);
}

/**
 * Apply a change to one task line. Supported change fields:
 *   newDate (YYYY-MM-DD or null)  -> 📅 due date
 *   scheduledDate (YYYY-MM-DD or null) -> ⏳ scheduled date
 *   time (HH:MM or null)          -> ⏰ reminder time
 *   complete (true)               -> [x] + ✅ today
 *   flagged (bool)                -> #PA-Top tag
 */
function applyChange(line, change, today) {
  const parsed = parseTaskLine(line);
  if (!parsed) throw new Error("Not a task line");
  let out = line;
  if (change.complete) {
    if (parsed.recurrence) {
      throw new Error("Recurring task: tick it in Obsidian so the Tasks plugin creates the next one");
    }
    out = completeLine(out, today);
  }
  if (change.newDate !== undefined) out = setDateField(out, "📅", change.newDate ? change.newDate.slice(0, 10) : null);
  if (change.scheduledDate !== undefined) out = setDateField(out, "⏳", change.scheduledDate);
  if (change.time !== undefined) out = setTime(out, change.time);
  if (change.flagged !== undefined) out = setTag(out, FLAG_TAG, !!change.flagged);
  return out;
}

/** Find the line index (0-based) of a task in a note, by block id, line number or name. */
function locateTask(lines, ref, name) {
  if (ref.blockId) {
    const tail = new RegExp(`\\s\\^${ref.blockId.replace(/[^\w-]/g, "")}\\s*$`);
    return lines.findIndex((l) => TASK_RE.test(l) && tail.test(l));
  }
  const expected = ref.hash || (name ? nameHash(name) : null);
  // Without a name or hash we can't tell whether the line still holds the same task.
  if (!expected) return -1;
  const matches = (i) => {
    const t = lines[i] !== undefined ? parseTaskLine(lines[i]) : null;
    return !!t && nameHash(t.name) === expected;
  };
  if (ref.lineNo && matches(ref.lineNo - 1)) return ref.lineNo - 1;
  // The note changed since the task list was read: fall back to the name, but only if it's unambiguous.
  const hits = lines.map((_, i) => i).filter(matches);
  return hits.length === 1 ? hits[0] : -1;
}

function formatNewTask({ name, dueDate, flagged }) {
  let line = `- [ ] ${name.trim()}`;
  if (flagged) line += ` #${FLAG_TAG}`;
  if (dueDate) line += ` 📅 ${dueDate.slice(0, 10)}`;
  return line;
}

// ─── Vault I/O ────────────────────────────────────────────────────────────────

function todayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function listNotes(vaultDir, dir = TASKS_DIR) {
  const abs = path.join(vaultDir, dir);
  if (!fs.existsSync(abs)) return [];
  const out = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listNotes(vaultDir, rel));
    else if (entry.name.endsWith(".md")) out.push(rel);
  }
  return out;
}

function readVault(vaultDir, now = new Date()) {
  const tasks = [];
  const projects = [];
  for (const rel of listNotes(vaultDir)) {
    const abs = path.join(vaultDir, rel);
    const content = fs.readFileSync(abs, "utf8");
    const { project, tasks: noteTasks } = parseNote(content, rel);
    if (!noteTasks.length) continue;

    noteTasks.forEach((t, i) => {
      // Like the OmniFocus feed, only leaf tasks: a task with subtasks is a heading, not an action.
      const next = noteTasks[i + 1];
      if (next && next.indent > t.indent) return;
      if (t.done || t.cancelled) return;
      tasks.push({
        id: t.id,
        name: t.name,
        project: t.project,
        dueDate: t.dueDate,
        scheduledDate: t.scheduledDate,
        time: t.time,
        flagged: t.tags.includes(FLAG_TAG),
        tags: t.tags,
        priority: t.priority,
        recurring: !!t.recurrence,
        estimatedMinutes: t.estimatedMinutes,
      });
    });

    if (rel === INBOX_NOTE) continue;
    const counted = noteTasks.filter((t) => !t.cancelled);
    const totalTasks = counted.length;
    const completedTasks = counted.filter((t) => t.done).length;
    const doneDates = counted.map((t) => t.doneDate).filter(Boolean).sort();
    const mtime = fs.statSync(abs).mtime;
    const lastDone = doneDates.length ? new Date(`${doneDates[doneDates.length - 1]}T12:00:00`) : null;
    const last = lastDone && lastDone > mtime ? lastDone : mtime;
    const daysSinceActivity = Math.max(0, Math.floor((now - last) / 86400000));
    const isStale = daysSinceActivity >= 14 && totalTasks > completedTasks;

    projects.push({
      ...project,
      note: "",
      lastModified: last.toISOString(),
      daysSinceActivity,
      totalTasks,
      completedTasks,
      remainingTasks: totalTasks - completedTasks,
      completionRate: totalTasks ? Math.round((completedTasks / totalTasks) * 100) : 0,
      isStale,
      stale: isStale,
    });
  }
  return { tasks, projects };
}

function safeNotePath(vaultDir, relPath) {
  const abs = path.resolve(vaultDir, relPath);
  if (!abs.startsWith(path.resolve(vaultDir) + path.sep) || !abs.endsWith(".md")) {
    throw new Error(`Refusing to touch a path outside the vault: ${relPath}`);
  }
  return abs;
}

/** Apply a batch of changes; edits each note once. Returns the number applied. */
function updateTasks(vaultDir, changes, today = todayKey()) {
  const byNote = new Map();
  for (const c of changes) {
    const ref = c.id ? splitTaskId(c.id) : null;
    if (!ref) throw new Error(`Unknown task id: ${c.id}`);
    if (!byNote.has(ref.relPath)) byNote.set(ref.relPath, []);
    byNote.get(ref.relPath).push({ ref, change: c });
  }
  let applied = 0;
  for (const [relPath, items] of byNote) {
    const abs = safeNotePath(vaultDir, relPath);
    const content = fs.readFileSync(abs, "utf8");
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    const lines = content.split(/\r?\n/);
    for (const { ref, change } of items) {
      const i = locateTask(lines, ref, change.name);
      if (i < 0) throw new Error(`Task not found in ${relPath}: ${change.name || change.id}`);
      lines[i] = applyChange(lines[i], change, today);
      applied++;
    }
    fs.writeFileSync(abs, lines.join(eol));
  }
  return applied;
}

/** Add a task to a project's note (matched by name) or to the Inbox note. */
function sameProjectName(a, b) {
  const clean = (s) => s.replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return clean(a) === clean(b);
}

function createTask(vaultDir, { name, dueDate, flagged, project }, matchProject = sameProjectName) {
  let relPath = INBOX_NOTE;
  if (project && project !== "📥 Inbox") {
    const { projects } = readVault(vaultDir);
    const hit = projects.find((p) => p.name === project) || projects.find((p) => matchProject(project, p.name));
    if (hit) relPath = hit.path;
  }
  const abs = safeNotePath(vaultDir, relPath);
  const content = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "# Inbox\n";
  const sep = content.endsWith("\n") ? "" : "\n";
  const newContent = `${content}${sep}${formatNewTask({ name, dueDate, flagged })}\n`;
  fs.writeFileSync(abs, newContent);
  const lineNo = newContent.split(/\r?\n/).length - 1;
  const { project: proj } = parseNote(newContent, relPath);
  return {
    id: taskId(relPath, null, lineNo, name.trim()),
    name: name.trim(),
    project: relPath === INBOX_NOTE ? "📥 Inbox" : proj.name,
    dueDate: dueDate || null,
    flagged: !!flagged,
  };
}

// ─── Task history (for the weekly snapshot) ──────────────────────────────────

const PILLAR_TAGS = {
  "P1-Fortitude": "fortitude",
  "P2-Family": "family",
  "P3-Finance": "finance",
  "P4-Forward": "forward",
  "P5-Freedom": "freedom",
};
const PILLAR_IDS = Object.values(PILLAR_TAGS);

function pillarFromTags(tags) {
  for (const tag of tags || []) if (PILLAR_TAGS[tag]) return PILLAR_TAGS[tag];
  return null;
}

/** The pillar a note belongs to: a Backlog/<Pillar>.md file name, else its most used pillar tag. */
function notePillar(relPath, tasks) {
  const base = path.basename(relPath, ".md").toLowerCase();
  if (relPath.includes("/Backlog/") && PILLAR_IDS.includes(base)) return base;
  const counts = {};
  for (const t of tasks) {
    const p = pillarFromTags(t.tags);
    if (p) counts[p] = (counts[p] || 0) + 1;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : null;
}

/**
 * Every task in one note, done and cancelled ones included, each with a pillar:
 * its own #P tag, else its parent task's, else the note's.
 */
function noteHistory(content, relPath) {
  const { project, tasks } = parseNote(content, relPath);
  const fallback = notePillar(relPath, tasks);
  const stack = []; // [{ indent, pillar }]
  return {
    project: { ...project, pillar: fallback },
    tasks: tasks.map((t, i) => {
      while (stack.length && stack[stack.length - 1].indent >= t.indent) stack.pop();
      const inherited = stack.length ? stack[stack.length - 1].pillar : fallback;
      const pillar = pillarFromTags(t.tags) || inherited;
      stack.push({ indent: t.indent, pillar });
      const next = tasks[i + 1];
      return {
        id: t.id,
        name: t.name,
        project: t.project,
        path: t.path,
        pillar: pillar || null,
        done: t.done,
        cancelled: t.cancelled,
        doneDate: t.doneDate,
        cancelledDate: t.cancelledDate,
        dueDate: t.dueDate,
        scheduledDate: t.scheduledDate,
        createdDate: t.createdDate,
        flagged: t.tags.includes(FLAG_TAG),
        priority: t.priority,
        recurring: !!t.recurrence,
        isParent: !!(next && next.indent > t.indent),
        // Habits are excluded from Due & Overdue, and Someday items aren't commitments yet.
        habit: relPath === HABITS_NOTE,
        someday: /someday/i.test(relPath),
      };
    }),
  };
}

/** All tasks and projects in the vault's Tasks folder, with pillars, for /history. */
function readTaskHistory(vaultDir, now = new Date()) {
  const { projects } = readVault(vaultDir, now);
  const byPath = new Map(projects.map((p) => [p.path, p]));
  const tasks = [];
  for (const rel of listNotes(vaultDir)) {
    const content = fs.readFileSync(path.join(vaultDir, rel), "utf8");
    const h = noteHistory(content, rel);
    tasks.push(...h.tasks);
    const p = byPath.get(rel);
    if (p) p.pillar = h.project.pillar;
  }
  return { tasks, projects, generatedAt: now.toISOString() };
}

module.exports = {
  parseTaskLine,
  noteHistory,
  readTaskHistory,
  parseNote,
  applyChange,
  locateTask,
  formatNewTask,
  splitTaskId,
  readVault,
  updateTasks,
  createTask,
  FLAG_TAG,
};
