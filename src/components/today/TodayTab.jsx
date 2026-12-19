import React, { useMemo, useState } from "react";
import { fmt } from "../../utils/formatters.js";
import { dateKey } from "../../utils/dates.js";
import { PILLARS, getPillar } from "../../data/priorities.js";
import { TodayFocusMatrix } from "./TodayFocusMatrix.jsx";
import { RunwayRadar } from "./RunwayRadar.jsx";
import { DailyLoadPlannerModal } from "./DailyLoadPlannerModal.jsx";
import { matchProjectNames } from "../../utils/projectMatcher.js";
import { usePersistentState } from "../../hooks/usePersistentState.js";

export default function TodayTab({
  ofTasks = [],
  ofProjects = [],
  onCompleteTask,
  onToggleFlag,
  onCreateTask,
  bridgeStatus,
  checkBridge,
  startBal,
  forecasts,
  cashZeroDate,
  lmData = [],
  totalDebt,
  debtMonthly,
  accounts = [],
  payoffDate,
  stalled,
  syncAllLM,
  lmSyncStatus,
  debtSyncStatus,
  priorities = [],
  pillars = PILLARS,
  runwayBasis = "checking",
  setRunwayBasis,
  checkingBal,
  totalCashBal,
  onNavigate,
  onBatchSyncTasks,
  t,
}) {
  const [isLoadPlannerOpen, setIsLoadPlannerOpen] = useState(false);
  // The last plan from the Daily Load Planner: { date, blocks: [{ id, name, start, end, duration }], overflow }
  const [savedPlan, setSavedPlan] = usePersistentState("dailyLoadPlan", null);
  const todaysPlan = savedPlan && savedPlan.date === dateKey(new Date()) ? savedPlan : null;
  const now = new Date();
  const dateFormatted = now.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  const hour = now.getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  const todayKey = dateKey(now);
  const overdueCount = useMemo(
    () => ofTasks.filter((t) => t.dueDate && t.dueDate < todayKey).length,
    [ofTasks, todayKey]
  );
  const dueTodayCount = useMemo(
    () => ofTasks.filter((t) => t.dueDate === todayKey).length,
    [ofTasks, todayKey]
  );
  const flaggedCount = useMemo(
    () => ofTasks.filter((t) => t.flagged).length,
    [ofTasks]
  );
  const activePriorities = useMemo(
    () => priorities.filter((p) => p.status === "active"),
    [priorities]
  );

  const nextDebtTarget = useMemo(() => {
    const active = (accounts || []).filter((a) => a.balance > 0 && a.paidOffMonth !== null);
    if (active.length === 0) return null;
    active.sort((a, b) => a.paidOffMonth - b.paidOffMonth);
    const target = active[0];
    const targetDate = new Date(now.getFullYear(), now.getMonth() + target.paidOffMonth, 1);
    return {
      ...target,
      formattedDate: targetDate.toLocaleDateString("en-US", { month: "short", year: "numeric" }),
    };
  }, [accounts, now]);

  const stalledPrioritiesCount = useMemo(() => {
    return activePriorities.filter((p) => {
      if (!p.ofProject) return p.currentValue === 0;
      const proj = (ofProjects || []).find((pr) => matchProjectNames(p.ofProject, pr.name));
      if (!proj) return false;
      const days = proj.daysSinceActivity;
      if (days !== null && days !== undefined && days < 7) return false;
      return proj.isStale || proj.stale;
    }).length;
  }, [activePriorities, ofProjects]);

  return (
    <div
      style={{
        maxWidth: 1280,
        margin: "0 auto",
        padding: "24px 20px 48px",
        display: "flex",
        flexDirection: "column",
        gap: 20,
      }}
    >
      {/* Header Banner */}
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 16,
          paddingBottom: 8,
          borderBottom: `1px solid ${t.border2}`,
        }}
      >
        <div>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: t.accent,
              textTransform: "uppercase",
              letterSpacing: ".12em",
            }}
          >
            {dateFormatted}
          </div>
          <h1
            style={{
              fontFamily: "'Plus Jakarta Sans',sans-serif",
              fontSize: 26,
              fontWeight: 800,
              color: t.text,
              letterSpacing: "-0.03em",
              margin: "4px 0 0",
            }}
          >
            {greeting}, Dorian.
          </h1>
        </div>

        {/* Status Indicators */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {/* Lunch Money Live Sync */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "4px 10px",
              background: t.surface,
              border: `1px solid ${t.border2}`,
              borderRadius: 6,
              fontSize: 11,
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background:
                  lmSyncStatus === "loading" || debtSyncStatus === "loading"
                    ? "#FBBF24"
                    : lmSyncStatus === "error" || debtSyncStatus === "error"
                    ? "#EF4444"
                    : "#10B981",
              }}
            />
            <span style={{ color: t.textDim }}>Lunch Money:</span>
            <span style={{ fontWeight: 600, color: t.text }}>
              {lmSyncStatus === "loading" || debtSyncStatus === "loading"
                ? "Syncing…"
                : lmSyncStatus === "error" || debtSyncStatus === "error"
                ? "Offline / Cached"
                : "Live Synced"}
            </span>
            {syncAllLM && (
              <button
                type="button"
                onClick={syncAllLM}
                disabled={lmSyncStatus === "loading" || debtSyncStatus === "loading"}
                title="Re-sync Lunch Money balances and recurring charges now"
                style={{
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  padding: 0,
                  fontSize: 12,
                  color: t.textDim,
                  lineHeight: 1,
                  marginLeft: 2,
                }}
              >
                ↻
              </button>
            )}
          </div>

          {/* Bridge Status Indicator */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "4px 10px",
              background: t.surface,
              border: `1px solid ${t.border2}`,
              borderRadius: 6,
              fontSize: 11,
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: bridgeStatus === "online" ? "#10B981" : "#EF4444",
              }}
            />
            <span style={{ color: t.textDim }}>OF Bridge:</span>
            <span style={{ fontWeight: 600, color: t.text }}>
              {bridgeStatus === "online" ? "Connected" : "Offline"}
            </span>
          </div>
          {bridgeStatus !== "online" && (
            <button
              className="btn"
              onClick={checkBridge}
              style={{ fontSize: 11, padding: "4px 8px" }}
            >
              ↻ Retry
            </button>
          )}
        </div>
      </div>

      {/* Executive Briefing Bar */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: 12,
        }}
      >
        {/* Task Velocity Brief */}
        <div
          style={{
            background: t.surface,
            border: `1px solid ${t.border2}`,
            borderRadius: 10,
            padding: "12px 16px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div
              style={{
                fontSize: 10,
                color: t.textDim,
                textTransform: "uppercase",
                letterSpacing: ".08em",
                fontWeight: 600,
              }}
            >
              Task Readiness
            </div>
            <button
              onClick={() => setIsLoadPlannerOpen(true)}
              style={{
                background: "none",
                border: "none",
                cursor: "pointer",
                padding: 0,
                fontSize: 11,
                fontWeight: 700,
                color: t.accent,
                display: "flex",
                alignItems: "center",
                gap: 4,
              }}
              title="Open Daily Load Planning Engine"
            >
              ⚡ Plan Day →
            </button>
          </div>
          <div style={{ fontSize: 13, color: t.text, fontWeight: 500 }}>
            {overdueCount > 0 ? (
              <span style={{ color: t.danger }}>{overdueCount} overdue items require review. </span>
            ) : null}
            {dueTodayCount > 0 ? (
              <span>{dueTodayCount} due today. </span>
            ) : (
              <span>Zero tasks due today. </span>
            )}
            {flaggedCount > 0 ? (
              <span style={{ color: t.warning }}>{flaggedCount} flagged priority.</span>
            ) : null}
          </div>
        </div>

        {/* Runway Brief */}
        <div
          style={{
            background: t.surface,
            border: `1px solid ${t.border2}`,
            borderRadius: 10,
            padding: "12px 16px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div
            style={{
              fontSize: 10,
              color: t.textDim,
              textTransform: "uppercase",
              letterSpacing: ".08em",
              fontWeight: 600,
            }}
          >
            Cash Velocity
          </div>
          <div style={{ fontSize: 13, color: t.text, fontWeight: 500 }}>
            {cashZeroDate ? (
              <span>
                Runway cliff projected on{" "}
                <strong style={{ color: t.danger }}>
                  {new Date(cashZeroDate + "T12:00:00").toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                  })}
                </strong>
                .
              </span>
            ) : (
              <span style={{ color: t.accent }}>
                Safe buffer maintained across 60-day horizon.
              </span>
            )}
          </div>
        </div>

        {/* Debt Trajectory Brief */}
        <div
          style={{
            background: t.surface,
            border: `1px solid ${t.border2}`,
            borderRadius: 10,
            padding: "12px 16px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div
            style={{
              fontSize: 10,
              color: t.textDim,
              textTransform: "uppercase",
              letterSpacing: ".08em",
              fontWeight: 600,
            }}
          >
            Debt Freedom Trajectory
          </div>
          <div style={{ fontSize: 13, color: t.text, fontWeight: 500 }}>
            {payoffDate ? (
              <span>
                Debt-free by{" "}
                <strong style={{ color: t.accent }}>
                  {payoffDate.toLocaleDateString("en-US", { month: "short", year: "numeric" })}
                </strong>{" "}
                ({fmt(debtMonthly)}/mo velocity).
              </span>
            ) : stalled ? (
              <span style={{ color: t.danger }}>Payoff stalled — increase monthly payments.</span>
            ) : (
              <span>Calculating debt horizon…</span>
            )}
          </div>
        </div>
      </div>

      {/* Strategic Priorities Quick Meter Bar */}
      {activePriorities.length > 0 && (
        <div
          style={{
            background: t.surface,
            border: `1px solid ${t.border2}`,
            borderRadius: 12,
            padding: "16px 20px",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 16 }}>🎯</span>
              <span
                style={{
                  fontFamily: "'Plus Jakarta Sans',sans-serif",
                  fontSize: 14,
                  fontWeight: 700,
                  color: t.text,
                  letterSpacing: "-0.01em",
                }}
              >
                Quarterly Strategic Priorities ({activePriorities.length})
              </span>
              {stalledPrioritiesCount > 0 && (
                <span
                  onClick={() => onNavigate("priorities")}
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    background: `${t.warning}18`,
                    color: t.warning,
                    border: `1px solid ${t.warning}40`,
                    borderRadius: 12,
                    padding: "2px 8px",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                  title={`${stalledPrioritiesCount} priority has zero activity in OmniFocus for 14+ days. Click to inspect.`}
                >
                  ⚠️ {stalledPrioritiesCount} Stalled
                </span>
              )}
            </div>
            <button
              className="btn"
              onClick={() => onNavigate("priorities")}
              style={{ fontSize: 11, padding: "3px 10px", color: t.textDim }}
            >
              Open Priorities Hub →
            </button>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
              gap: 12,
            }}
          >
            {activePriorities.map((p) => {
              const pillar = getPillar(pillars, p.pillar);
              const pct =
                p.targetValue > 0
                  ? Math.min(100, Math.round((p.currentValue / p.targetValue) * 100))
                  : 0;
              return (
                <div
                  key={p.id}
                  onClick={() => onNavigate("priorities")}
                  style={{
                    background: t.surface2,
                    border: `1px solid ${t.border2}`,
                    borderLeft: `3px solid ${pillar.color}`,
                    borderRadius: 8,
                    padding: "10px 14px",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    transition: "transform .12s",
                  }}
                  onMouseOver={(e) => (e.currentTarget.style.transform = "translateY(-1px)")}
                  onMouseOut={(e) => (e.currentTarget.style.transform = "none")}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: t.text }}>
                      {pillar.icon} {p.title}
                    </span>
                    <span style={{ fontSize: 11, fontWeight: 600, color: pillar.color }}>
                      {p.currentValue} / {p.targetValue} {p.unit}
                    </span>
                  </div>
                  <div
                    style={{
                      width: "100%",
                      height: 5,
                      background: t.border2,
                      borderRadius: 3,
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${pct}%`,
                        height: "100%",
                        background: pillar.color,
                        borderRadius: 3,
                      }}
                    />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 9, color: t.textDim }}>
                    <span>{pct}% complete</span>
                    {p.targetDate && <span>Target: {p.targetDate}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {todaysPlan && todaysPlan.blocks.length > 0 && (
        <div
          style={{
            background: t.surface,
            border: `1px solid ${t.border}`,
            borderRadius: 12,
            padding: "12px 16px",
            marginBottom: 20,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <div style={{ fontSize: 10, color: t.textDim, textTransform: "uppercase", letterSpacing: ".08em", fontWeight: 600 }}>
              Today's Plan · {todaysPlan.blocks.length} blocks
              {todaysPlan.overflow > 0 ? ` · ${todaysPlan.overflow} didn't fit` : ""}
            </div>
            <button
              onClick={() => setIsLoadPlannerOpen(true)}
              style={{ background: "none", border: "none", cursor: "pointer", padding: 0, fontSize: 11, fontWeight: 700, color: t.accent }}
            >
              Re-plan →
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {todaysPlan.blocks.map((b) => {
              // Completed tasks drop out of the open-task list; only trust that while the bridge is up.
              const done = bridgeStatus === "online" && !ofTasks.some((task) => task.id === b.id);
              return (
                <div key={b.id} style={{ display: "flex", gap: 10, fontSize: 12, color: done ? t.textDim : t.text }}>
                  <span style={{ fontVariantNumeric: "tabular-nums", minWidth: 92, color: t.textDim }}>
                    {b.start}–{b.end}
                  </span>
                  <span style={{ textDecoration: done ? "line-through" : "none" }}>{b.name}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Command Center Grid: 2 Columns */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 20,
          alignItems: "start",
        }}
      >
        {/* Left: Execution Focus Matrix */}
        <TodayFocusMatrix
          ofTasks={ofTasks}
          onCompleteTask={onCompleteTask}
          onToggleFlag={onToggleFlag}
          onCreateTask={onCreateTask}
          bridgeStatus={bridgeStatus}
          onNavigateTasks={() => onNavigate("tasks")}
          onOpenLoadPlanner={() => setIsLoadPlannerOpen(true)}
          t={t}
        />

        {/* Right: Financial Radar & Debt Snapshot */}
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <RunwayRadar
            startBal={startBal}
            forecasts={forecasts}
            cashZeroDate={cashZeroDate}
            lmData={lmData}
            runwayBasis={runwayBasis}
            setRunwayBasis={setRunwayBasis}
            checkingBal={checkingBal}
            totalCashBal={totalCashBal}
            onNavigateCashflow={() => onNavigate("cashflow")}
            t={t}
          />

          {/* Debt Payoff Milestone Card */}
          <div
            style={{
              background: t.surface,
              border: `1px solid ${t.border2}`,
              borderRadius: 12,
              padding: 20,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 16 }}>💳</span>
                <span
                  style={{
                    fontFamily: "'Plus Jakarta Sans',sans-serif",
                    fontSize: 14,
                    fontWeight: 700,
                    color: t.text,
                    letterSpacing: "-0.01em",
                  }}
                >
                  Debt Payoff Velocity
                </span>
              </div>
              <button
                className="btn"
                onClick={() => onNavigate("payoff")}
                style={{ fontSize: 11, padding: "3px 10px", color: t.textDim }}
              >
                Open Payoff Plan →
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div
                style={{
                  background: t.surface2,
                  border: `1px solid ${t.border2}`,
                  borderRadius: 8,
                  padding: "10px 12px",
                }}
              >
                <div style={{ fontSize: 9, color: t.textDim, textTransform: "uppercase", fontWeight: 600 }}>
                  Remaining Principal
                </div>
                <div style={{ fontSize: 18, fontWeight: 800, color: t.danger, marginTop: 2 }}>
                  {fmt(totalDebt)}
                </div>
              </div>

              <div
                style={{
                  background: t.surface2,
                  border: `1px solid ${t.border2}`,
                  borderRadius: 8,
                  padding: "10px 12px",
                }}
              >
                <div style={{ fontSize: 9, color: t.textDim, textTransform: "uppercase", fontWeight: 600 }}>
                  Debt-Free Month
                </div>
                <div style={{ fontSize: 18, fontWeight: 800, color: t.accent, marginTop: 2 }}>
                  {payoffDate
                    ? payoffDate.toLocaleDateString("en-US", { month: "short", year: "numeric" })
                    : "—"}
                </div>
              </div>
            </div>

            {nextDebtTarget && (
              <div
                style={{
                  background: `${t.accent}0d`,
                  border: `1px solid ${t.accent}30`,
                  borderRadius: 8,
                  padding: "10px 12px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ fontSize: 9, color: t.accent, textTransform: "uppercase", fontWeight: 700, letterSpacing: ".06em" }}>
                    🎯 Next Target To Clear
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: t.text, marginTop: 1 }}>
                    {nextDebtTarget.name}
                  </div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: t.accent }}>
                    {nextDebtTarget.formattedDate}
                  </div>
                  <div style={{ fontSize: 10, color: t.textDim, marginTop: 1 }}>
                    +{fmt(nextDebtTarget.minPayment)}/mo unlocked
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <DailyLoadPlannerModal
        isOpen={isLoadPlannerOpen}
        onClose={() => setIsLoadPlannerOpen(false)}
        ofTasks={ofTasks}
        bridgeStatus={bridgeStatus}
        onBatchSyncTasks={onBatchSyncTasks}
        onSavePlan={setSavedPlan}
        t={t}
      />
    </div>
  );
}
