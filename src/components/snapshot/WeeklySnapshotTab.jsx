import React, { useCallback, useEffect, useMemo, useState } from "react";
import { usePersistentState } from "../../hooks/usePersistentState.js";
import { getBridgeUrl } from "../../utils/config.js";
import { getPillar, PILLARS } from "../../data/priorities.js";
import { buildWeeklySnapshot, weekStartOf, shiftKey, toKey } from "../../utils/weeklySnapshot.js";

const OTHER_PILLAR = { id: "other", name: "Unsorted", icon: "⚫️", color: "#64748B", bg: "#64748B18" };

function pillarMeta(pillars, id) {
  return id === "other" ? OTHER_PILLAR : getPillar(pillars, id);
}

function shortDate(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function weekday(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short" });
}

/** Markdown version of the snapshot, for pasting into the vault's weekly note. */
export function snapshotMarkdown(snap, pillars) {
  const name = (id) => {
    const p = pillarMeta(pillars, id);
    return `${p.icon} ${p.name}`;
  };
  const lines = [
    `## Weekly snapshot (${shortDate(snap.weekStart)} to ${shortDate(snap.weekEnd)})`,
    "",
    `**Done:** ${snap.doneCount} tasks (4-week average ${snap.avgDone.toFixed(1)}). **Overdue:** ${snap.overdueCount}.`,
    "",
    "### Where I stand",
    ...snap.pillars
      .filter((p) => p.id !== "other" || p.done || p.open)
      .map(
        (p) =>
          `- ${name(p.id)}: ${p.done} done, ${p.overdue} overdue` +
          (p.daysSinceDone !== null ? `, last win ${p.daysSinceDone}d ago` : ", no wins yet") +
          (p.stalledProjects.length ? `, stalled: ${p.stalledProjects.map((s) => s.name).join(", ")}` : "")
      ),
    "",
    "### Focus next week",
    ...snap.focus.map((f, i) => `${i + 1}. ${f.task ? f.task.name : `Restart ${f.project.name}`} (${name(f.pillar)}: ${f.reason})`),
    "",
    "### What got done",
    ...snap.done.map((t) => `- [x] ${t.name} (${name(t.pillar || "other")}, ${weekday(t.doneDate)})`),
  ];
  return lines.join("\n");
}

export default function WeeklySnapshotTab({ bridgeStatus, priorities = [], pillars = PILLARS, t }) {
  const [history, setHistory] = usePersistentState("snapshot.history", null);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const today = toKey(new Date());
  const [weekStart, setWeekStart] = useState(() => weekStartOf(today));

  const fetchHistory = useCallback(async () => {
    setStatus("loading");
    setError("");
    try {
      const r = await fetch(`${getBridgeUrl()}/history`, { signal: AbortSignal.timeout(30000) });
      const data = await r.json();
      if (!data.success) throw new Error(data.error || "The bridge has no /history route. Is OBSIDIAN_VAULT set?");
      setHistory({ tasks: data.tasks, projects: data.projects, fetchedAt: new Date().toISOString() });
      setStatus("done");
    } catch (err) {
      setError(err.message);
      setStatus("error");
    }
  }, [setHistory]);

  useEffect(() => {
    if (bridgeStatus === "online") fetchHistory();
  }, [bridgeStatus, fetchHistory]);

  const snap = useMemo(() => {
    if (!history) return null;
    return buildWeeklySnapshot({ tasks: history.tasks, projects: history.projects, priorities, weekStart, today });
  }, [history, priorities, weekStart, today]);

  const copyMarkdown = async () => {
    if (!snap) return;
    try {
      await navigator.clipboard.writeText(snapshotMarkdown(snap, pillars));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Couldn't copy to the clipboard");
    }
  };

  const card = {
    background: t.surface,
    border: `1px solid ${t.border2}`,
    borderRadius: 12,
    padding: "18px 20px",
  };
  const h2 = { fontSize: 13, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: t.textMuted, margin: "0 0 12px" };
  const isThisWeek = weekStart === weekStartOf(today);

  return (
    <div style={{ padding: "22px 24px", maxWidth: 1100, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div>
          <div style={{ fontSize: 22, fontWeight: 800, color: t.text }}>
            {isThisWeek ? "This week" : "Week of"} {shortDate(weekStart)} to {shortDate(shiftKey(weekStart, 6))}
          </div>
          <div style={{ fontSize: 12, color: t.textDim, marginTop: 2 }}>
            {snap ? snap.weekLabel : ""}
            {history?.fetchedAt ? ` · from Obsidian, read ${new Date(history.fetchedAt).toLocaleString()}` : ""}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button className="btn" onClick={() => setWeekStart((w) => shiftKey(w, -7))} aria-label="Previous week">‹ Prev</button>
          <button className="btn" onClick={() => setWeekStart(weekStartOf(today))} disabled={isThisWeek}>This week</button>
          <button className="btn" onClick={() => setWeekStart((w) => shiftKey(w, 7))} disabled={isThisWeek} aria-label="Next week">Next ›</button>
          <button className="btn" onClick={fetchHistory} disabled={status === "loading"}>
            {status === "loading" ? "Reading vault…" : "↻ Refresh"}
          </button>
          <button className="btn" onClick={copyMarkdown} disabled={!snap}>{copied ? "Copied ✓" : "Copy as Markdown"}</button>
        </div>
      </div>

      {error && (
        <div style={{ ...card, borderColor: t.dangerBd, background: t.dangerBg, color: t.danger, fontSize: 13 }}>
          Couldn't read the vault: {error}
        </div>
      )}

      {!snap && (
        <div style={{ ...card, color: t.textMuted, fontSize: 14, lineHeight: 1.6 }}>
          No vault data yet. Start the bridge with <code>OBSIDIAN_VAULT</code> pointing at your vault, then press Refresh.
        </div>
      )}

      {snap && (
        <>
          {/* Headline numbers */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12 }}>
            <Stat t={t} label="Tasks done" value={snap.doneCount} sub={`4-week avg ${snap.avgDone.toFixed(1)}`} tone={snap.doneCount >= snap.avgDone ? t.accent : t.warning} />
            <Stat t={t} label="Milestones closed" value={snap.milestones.length} sub={snap.milestones[0]?.name || "None this week"} />
            <Stat t={t} label="Overdue" value={snap.overdueCount} sub={`of ${snap.openCount} open`} tone={snap.overdueCount ? t.danger : t.accent} />
            <Stat t={t} label="Quietest pillar" value={quietest(snap, pillars)} sub="longest since a finished task" />
          </div>

          {/* Focus next week */}
          <div style={card}>
            <h2 style={h2}>🎯 Focus next week</h2>
            {snap.focus.length === 0 ? (
              <div style={{ color: t.textMuted, fontSize: 14 }}>Nothing is overdue, stalled or neglected. Keep the pace.</div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 }}>
                {snap.focus.map((f, i) => {
                  const p = pillarMeta(pillars, f.pillar);
                  return (
                    <div key={i} style={{ border: `1px solid ${p.color}55`, background: p.bg, borderRadius: 10, padding: "12px 14px" }}>
                      <div style={{ fontSize: 11, color: p.color, fontWeight: 700 }}>{i + 1}. {p.icon} {p.name}</div>
                      <div style={{ fontSize: 14, color: t.text, fontWeight: 600, margin: "6px 0 4px" }}>
                        {f.task ? f.task.name : `Restart ${f.project.name}`}
                      </div>
                      <div style={{ fontSize: 12, color: t.textMuted }}>{f.reason}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Where you stand */}
          <div style={card}>
            <h2 style={h2}>🧭 Where you stand</h2>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {snap.pillars
                .filter((p) => p.id !== "other" || p.done || p.open)
                .map((p) => (
                  <PillarRow key={p.id} row={p} meta={pillarMeta(pillars, p.id)} t={t} />
                ))}
            </div>
          </div>

          {/* What got done */}
          <div style={card}>
            <h2 style={h2}>✅ What got done</h2>
            {snap.doneCount === 0 ? (
              <div style={{ color: t.textMuted, fontSize: 14 }}>No tasks ticked off this week yet.</div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 14 }}>
                {snap.pillars
                  .filter((p) => p.doneTasks.length)
                  .map((p) => {
                    const meta = pillarMeta(pillars, p.id);
                    return (
                      <div key={p.id}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: meta.color, marginBottom: 6 }}>
                          {meta.icon} {meta.name} · {p.doneTasks.length}
                        </div>
                        {p.doneTasks.map((task) => (
                          <div key={task.id} style={{ display: "flex", gap: 8, fontSize: 13, color: t.textSub, padding: "3px 0" }}>
                            <span style={{ color: t.textDim, width: 30, flexShrink: 0 }}>{weekday(task.doneDate)}</span>
                            <span>{task.name}</span>
                          </div>
                        ))}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function quietest(snap, pillars) {
  const p = snap.pillars
    .filter((x) => x.id !== "other")
    .sort((a, b) => (b.daysSinceDone ?? Infinity) - (a.daysSinceDone ?? Infinity))[0];
  if (!p) return "None";
  const meta = pillarMeta(pillars, p.id);
  return `${meta.icon} ${meta.name}`;
}

function Stat({ label, value, sub, tone, t }) {
  return (
    <div style={{ background: t.surface, border: `1px solid ${t.border2}`, borderRadius: 12, padding: "14px 16px" }}>
      <div style={{ fontSize: 11, color: t.textDim, textTransform: "uppercase", letterSpacing: "0.06em" }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 800, color: tone || t.text, margin: "4px 0 2px" }}>{value}</div>
      <div style={{ fontSize: 12, color: t.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sub}</div>
    </div>
  );
}

function PillarRow({ row, meta, t }) {
  const scale = Math.max(row.done, row.avgDone, 1);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "150px 1fr", gap: 14, alignItems: "start", padding: "8px 0", borderTop: `1px solid ${t.border}` }}>
      <div style={{ fontWeight: 700, color: meta.color, fontSize: 14 }}>
        {meta.icon} {meta.name}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {/* Done this week vs average */}
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ position: "relative", flex: 1, height: 8, background: t.surface2, borderRadius: 4 }}>
            <div style={{ width: `${(row.done / scale) * 100}%`, height: "100%", background: meta.color, borderRadius: 4 }} />
            <div
              title={`4-week average ${row.avgDone.toFixed(1)}`}
              style={{ position: "absolute", top: -3, left: `calc(${(row.avgDone / scale) * 100}% - 1px)`, width: 2, height: 14, background: t.textMuted }}
            />
          </div>
          <div style={{ fontSize: 12, color: t.textSub, width: 120, flexShrink: 0 }}>
            {row.done} done · avg {row.avgDone.toFixed(1)}
          </div>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", fontSize: 12, color: t.textMuted }}>
          <span>{row.open} open</span>
          <span style={{ color: row.overdue ? t.danger : t.textMuted }}>{row.overdue} overdue</span>
          <span style={{ color: row.daysSinceDone === null || row.daysSinceDone >= 7 ? t.warning : t.textMuted }}>
            {row.daysSinceDone === null ? "no finished tasks yet" : row.daysSinceDone === 0 ? "last win today" : `last win ${row.daysSinceDone}d ago`}
          </span>
          {row.stalledProjects.map((s) => (
            <span key={s.id} style={{ color: t.warning }}>stalled: {s.name}</span>
          ))}
        </div>
        {row.priorities.map((p) => (
          <div key={p.id} style={{ fontSize: 12, color: t.textSub }}>
            🎯 {p.title}: <b>{p.currentValue}</b> / {p.targetValue} {p.unit}
            {p.status === "paused" ? " (paused)" : ""}
          </div>
        ))}
        {row.nextTask && (
          <div style={{ fontSize: 12, color: t.textDim }}>
            Next: {row.nextTask.name}
            {row.nextTask.dueDate ? ` · due ${shortDate(row.nextTask.dueDate)}` : ""}
          </div>
        )}
      </div>
    </div>
  );
}
