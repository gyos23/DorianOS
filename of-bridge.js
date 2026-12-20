#!/usr/bin/env node
/**
 * Dorian OS — OmniFocus Bridge Server
 * Runs on your Mac at http://localhost:3131
 * Receives task changes from the Vercel app and writes them to OmniFocus via AppleScript.
 *
 * Start:  node of-bridge.js
 * Stop:   Ctrl+C (or it auto-runs via launchd if you set that up)
 */

const http = require("http");
const { exec } = require("child_process");
const { isAllowedOrigin } = require("./bridge-cors.js");
const vault = require("./obsidian-vault.js");

// Set OBSIDIAN_VAULT to the vault folder to read tasks from Obsidian instead of OmniFocus.
const OBSIDIAN_VAULT = process.env.OBSIDIAN_VAULT || "";
const TASK_SOURCE = OBSIDIAN_VAULT ? "obsidian" : "omnifocus";

const PORT = 3131;
// Claude sometimes wraps JSON replies in a ```json fence despite instructions not to.
function stripJsonFence(text) {
  return text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
}

// ─── AppleScript builder ──────────────────────────────────────────────────────
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];

function toAppleScriptDate(iso) {
  const [datePart, timePart] = iso.split(/[T ]/);
  const [yr, mo, dy] = datePart.split("-");
  const monthName = MONTHS[parseInt(mo)-1];
  if (timePart) {
    const timeFormatted = timePart.length === 5 ? `${timePart}:00` : timePart;
    return `${monthName} ${parseInt(dy)}, ${yr} ${timeFormatted}`;
  }
  return `${monthName} ${parseInt(dy)}, ${yr}`;
}

function buildScript(changes) {
  const lines = [];
  for (const c of changes) {
    const byId   = `first flattened task whose id = "${c.id}"`;
    const byName = `first flattened task whose name = "${(c.name||"").replace(/\\/g,"\\\\").replace(/"/g,'\\"')}"`;
    const lookup = c.id ? byId : byName;

    if (c.complete) {
      lines.push(`  set completed of (${lookup}) to true`);
    }
    if (c.newDate) {
      const dateStr = toAppleScriptDate(c.newDate);
      lines.push(`  set due date of (${lookup}) to date "${dateStr}"`);
    } else if (c.newDate === null) {
      lines.push(`  set due date of (${lookup}) to missing value`);
    }
    if (c.scheduledDate) {
      // Planned date needs OmniFocus 4.7+; time blocks must not overwrite the due date.
      const when = c.time ? `${c.scheduledDate}T${c.time}` : c.scheduledDate;
      lines.push(`  set planned date of (${lookup}) to date "${toAppleScriptDate(when)}"`);
    }
    if (c.estimatedMinutes !== undefined) {
      if (c.estimatedMinutes === null) {
        lines.push(`  set estimated minutes of (${lookup}) to missing value`);
      } else {
        lines.push(`  set estimated minutes of (${lookup}) to ${parseInt(c.estimatedMinutes, 10)}`);
      }
    }
  }

  if (!lines.length) return null;

  return `tell application "OmniFocus"
  tell document 1
${lines.join("\n")}
  end tell
end tell`;
}

// ─── Run AppleScript ──────────────────────────────────────────────────────────
const fs   = require("fs");
const path = require("path");
const os   = require("os");

function runAppleScript(script, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const tmpFile = path.join(os.tmpdir(), `dorianOS_${Date.now()}.applescript`);
    fs.writeFileSync(tmpFile, script, "utf8");
    exec(`osascript "${tmpFile}"`, { timeout }, (err, stdout, stderr) => {
      fs.unlink(tmpFile, ()=>{});
      if (err) reject(new Error(stderr || err.message));
      else resolve(stdout.trim());
    });
  });
}

// ─── HTTP Server ──────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || "";

  // CORS — allow your Vercel app (production + previews) + localhost
  const allowed = isAllowedOrigin(origin);
  if (allowed) {
    res.setHeader("Access-Control-Allow-Origin", origin || "*");
    // Chrome's Private Network Access check: a public HTTPS page (the
    // Vercel preview) fetching a private address (localhost) has to get
    // this back on the preflight, or the browser blocks the request
    // before it ever reaches us — a plain Allow-Origin isn't enough.
    if (req.headers["access-control-request-private-network"] === "true") {
      res.setHeader("Access-Control-Allow-Private-Network", "true");
    }
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  // Preflight
  if (req.method === "OPTIONS") {
    res.writeHead(204); res.end(); return;
  }

  // Health check
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", version: "1.2.0", taskSource: TASK_SOURCE }));
    return;
  }

  if (TASK_SOURCE === "obsidian" && (await handleObsidianRoute(req, res))) return;

  // ── Live task fetch endpoint ──────────────────────────────────────────────
  if (req.method === "GET" && req.url === "/tasks") {
    console.log(`[${new Date().toLocaleTimeString()}] Fetching active tasks from OmniFocus...`);
    const fetchScript = `
tell application "OmniFocus"
  tell default document
    set output to ""

    -- 1. Inbox tasks
    set inbTasks to every inbox task
    repeat with t in inbTasks
      if effectively completed of t is false and effectively dropped of t is false then
        set tDue to ""
        if due date of t is not missing value then
          set tDue to (due date of t) as string
        end if
        set tEst to ""
        try
          if estimated minutes of t is not missing value then
            set tEst to (estimated minutes of t) as string
          end if
        end try
        set tPlan to ""
        try
          if planned date of t is not missing value then
            set tPlan to (planned date of t) as string
          end if
        end try
        set output to output & (id of t) & "|" & (name of t) & "|📥 Inbox|" & tDue & "|" & (flagged of t as string) & "||" & tEst & "|" & tPlan & linefeed
      end if
    end repeat

    -- 2. Active project leaf tasks
    set actProjs to every flattened project whose status is active status
    repeat with p in actProjs
      set pName to name of p
      set pTasks to every flattened task of p
      repeat with t in pTasks
        if effectively completed of t is false and effectively dropped of t is false and (number of tasks of t is 0) then
          set tDue to ""
          if due date of t is not missing value then
            set tDue to (due date of t) as string
          end if
          set tTags to ""
          try
            set tagList to (name of every tag of t)
            set AppleScript's text item delimiters to ","
            set tTags to tagList as string
            set AppleScript's text item delimiters to ""
          end try
          set tEst to ""
          try
            if estimated minutes of t is not missing value then
              set tEst to (estimated minutes of t) as string
            end if
          end try
          set tPlan to ""
          try
            if planned date of t is not missing value then
              set tPlan to (planned date of t) as string
            end if
          end try
          set output to output & (id of t) & "|" & (name of t) & "|" & pName & "|" & tDue & "|" & (flagged of t as string) & "|" & tTags & "|" & tEst & "|" & tPlan & linefeed
        end if
      end repeat
    end repeat

    return output
  end tell
end tell`;

    try {
      const raw = await runAppleScript(fetchScript, 60000);

      function parseASDate(str) {
        if (!str || !str.trim()) return null;
        try {
          const d = new Date(str.replace(" at ", " "));
          if (!isNaN(d)) {
            return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
          }
          // Fallback: DD/MM/YYYY
          const m = str.match(/(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})/);
          if (m) {
            return `${m[3]}-${m[2].padStart(2,"0")}-${m[1].padStart(2,"0")}`;
          }
          return null;
        } catch { return null; }
      }

      const tasks = raw.split(/\r\n|\r|\n/)
        .filter(line => line.includes("|"))
        .map(line => {
          const parts = line.split("|");
          const rawTags = parts[5] ? parts[5].split(",").map(s => s.trim()).filter(Boolean) : [];
          const estMin = parts[6] ? parseInt(parts[6].trim(), 10) : null;
          return {
            id:      parts[0] || "",
            name:    parts[1] || "",
            project: parts[2] || "",
            dueDate: parseASDate(parts[3]) || null,
            flagged: parts[4]?.trim() === "true",
            tags:    rawTags,
            estimatedMinutes: (!isNaN(estMin) && estMin > 0) ? estMin : null,
            // Planned date (OmniFocus 4.7+), where the Daily Load Planner puts time blocks.
            scheduledDate: parseASDate(parts[7]) || null,
          };
        })
        .filter(t => t.id && t.name);

      console.log(`[${new Date().toLocaleTimeString()}] ✓ Returned ${tasks.length} active tasks`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true, tasks }));
    } catch (err) {
      console.error(`[${new Date().toLocaleTimeString()}] ✗ Error fetching tasks:`, err.message);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // ── Live projects and notes fetch endpoint ─────────────────────────────────
  if (req.method === "GET" && req.url === "/projects") {
    console.log(`[${new Date().toLocaleTimeString()}] Fetching active projects, completion rates, and pacing metrics from OmniFocus...`);
    const fetchProjsScript = `
tell application "OmniFocus"
  tell default document
    set output to ""
    set actProjs to every flattened project whose status is active status
    repeat with p in actProjs
      set pId to (id of p as string)
      set pName to (name of p as string)
      set pNote to (note of p as string)
      
      -- Milestone due date
      set pDue to ""
      if due date of p is not missing value then
        set pDue to (due date of p) as string
      end if

      -- Modification date & latest task activity
      set maxDate to missing value
      if modification date of p is not missing value then
        set maxDate to modification date of p
      end if

      -- Task completion stats & latest task activity
      set allT to every flattened task of p
      set totalCount to count of allT
      set doneCount to 0
      repeat with t in allT
        if completed of t is true then
          set doneCount to doneCount + 1
          if completion date of t is not missing value then
            if maxDate is missing value or (completion date of t) > maxDate then
              set maxDate to completion date of t
            end if
          end if
        end if
        if modification date of t is not missing value then
          if maxDate is missing value or (modification date of t) > maxDate then
            set maxDate to modification date of t
          end if
        end if
      end repeat

      set pMod to ""
      if maxDate is not missing value then
        set pMod to maxDate as string
      end if

      set output to output & pId & "<OF_FIELD>" & pName & "<OF_FIELD>" & pNote & "<OF_FIELD>" & pDue & "<OF_FIELD>" & pMod & "<OF_FIELD>" & totalCount & "<OF_FIELD>" & doneCount & "<OF_ROW>"
    end repeat
    return output
  end tell
end tell`;

    try {
      const raw = await runAppleScript(fetchProjsScript, 45000);
      const rows = raw.split("<OF_ROW>").map(r => r.trim()).filter(Boolean);
      const projects = rows.map(r => {
        const parts = r.split("<OF_FIELD>");
        const id = (parts[0] || "").trim();
        const name = (parts[1] || "").trim();
        const note = (parts[2] || "").trim();
        const rawDue = (parts[3] || "").trim();
        const rawMod = (parts[4] || "").trim();
        const totalTasks = parseInt(parts[5] || "0", 10);
        const completedTasks = parseInt(parts[6] || "0", 10);

        function parseDate(str) {
          if (!str) return null;
          try {
            const d = new Date(str.replace(" at ", " "));
            if (!isNaN(d.getTime())) return d.toISOString();
          } catch (_) {}
          return null;
        }

        const dueDate = parseDate(rawDue);
        const lastModified = parseDate(rawMod);
        const completionRate = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
        
        let daysSinceActivity = null;
        if (lastModified) {
          const diffMs = Date.now() - new Date(lastModified).getTime();
          daysSinceActivity = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
        }

        const isStale = daysSinceActivity !== null && daysSinceActivity >= 14 && totalTasks > completedTasks;

        return {
          id,
          name,
          note,
          dueDate,
          lastModified,
          daysSinceActivity,
          totalTasks,
          completedTasks,
          remainingTasks: Math.max(0, totalTasks - completedTasks),
          completionRate,
          isStale,
          stale: isStale,
        };
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true, projects }));
    } catch (err) {
      console.error(`[${new Date().toLocaleTimeString()}] ✗ Error fetching projects:`, err.message);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // ── Update project note endpoint ──────────────────────────────────────────
  if (req.method === "POST" && req.url === "/projects/note") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const { projectName, projectId, note } = JSON.parse(body || "{}");
        if (!projectName && !projectId) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Project name or ID required" }));
          return;
        }

        const safeNote = (note || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        let findClause = "";
        if (projectId) {
          const safeId = projectId.replace(/["\\]/g, "");
          findClause = `whose id is "${safeId}"`;
        } else {
          const safeName = projectName.replace(/["\\]/g, "");
          findClause = `whose name is "${safeName}"`;
        }

        const script = `tell application "OmniFocus"
  tell default document
    try
      set p to (first flattened project ${findClause})
      set note of p to "${safeNote}"
      return "ok"
    on error errMsg
      return "error: " & errMsg
    end try
  end tell
end tell`;

        const result = await runAppleScript(script);
        if (result && result.startsWith("error:")) {
          throw new Error(result);
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, projectName }));
      } catch (err) {
        console.error(`[${new Date().toLocaleTimeString()}] ✗ Error updating project note:`, err.message);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // Sync endpoint
  if (req.method === "POST" && req.url === "/sync") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const { changes } = JSON.parse(body);
        if (!Array.isArray(changes) || changes.length === 0) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "No changes provided" }));
          return;
        }

        const script = buildScript(changes);
        if (!script) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Could not build AppleScript from changes" }));
          return;
        }

        console.log(`[${new Date().toLocaleTimeString()}] Syncing ${changes.length} change(s) to OmniFocus...`);
        console.log("AppleScript:\n" + script);
        await runAppleScript(script);
        console.log(`[${new Date().toLocaleTimeString()}] ✓ Done`);

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, synced: changes.length }));
      } catch (err) {
        console.error(`[${new Date().toLocaleTimeString()}] ✗ Error:`, err.message);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // Complete task endpoint
  if (req.method === "POST" && req.url === "/tasks/complete") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const { id } = JSON.parse(body || "{}");
        if (!id) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Task ID required" }));
          return;
        }
        const safeId = id.replace(/["\\]/g, "");
        const script = `tell application "OmniFocus"
  tell default document
    try
      set t to (first flattened task whose id is "${safeId}")
      mark complete t
      return "ok"
    on error
      set t to (inbox task id "${safeId}")
      mark complete t
      return "ok"
    end try
  end tell
end tell`;
        await runAppleScript(script);
        console.log(`[${new Date().toLocaleTimeString()}] ✓ Completed task ${id}`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, id }));
      } catch (err) {
        console.error(`[${new Date().toLocaleTimeString()}] ✗ Complete failed:`, err.message);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // Create inbox task endpoint
  if (req.method === "POST" && req.url === "/tasks/create") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const { name, dueDate, flagged, project } = JSON.parse(body || "{}");
        if (!name || !name.trim()) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Task name required" }));
          return;
        }
        const safeName = name.replace(/["\\]/g, "\\$&");
        let dateProp = "";
        if (dueDate) {
          const d = new Date(dueDate.includes("T") ? dueDate : `${dueDate}T00:00:00`);
          if (!isNaN(d)) {
            const formatted = d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) + " 17:00:00";
            dateProp = `, due date:date "${formatted}"`;
          }
        }
        const flagProp = flagged ? ", flagged:true" : "";
        const targetProject = project && project !== "📥 Inbox" ? project.replace(/["\\]/g, "\\$&") : null;

        let script;
        if (targetProject) {
          // Strip emojis for fallback matching
          const cleanTarget = targetProject.replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}]/gu, "").trim();
          script = `tell application "OmniFocus"
  tell default document
    try
      set p to (first flattened project whose name is "${targetProject}")
      set newTask to make new task with properties {name:"${safeName}"${flagProp}${dateProp}} at end of tasks of p
      return id of newTask
    on error
      try
        set p to (first flattened project whose name contains "${cleanTarget}")
        set newTask to make new task with properties {name:"${safeName}"${flagProp}${dateProp}} at end of tasks of p
        return id of newTask
      on error
        set newTask to make new inbox task with properties {name:"${safeName}"${flagProp}${dateProp}}
        return id of newTask
      end try
    end try
  end tell
end tell`;
        } else {
          script = `tell application "OmniFocus"
  tell default document
    set newTask to make new inbox task with properties {name:"${safeName}"${flagProp}${dateProp}}
    return id of newTask
  end tell
end tell`;
        }
        const newId = await runAppleScript(script);
        console.log(`[${new Date().toLocaleTimeString()}] ✓ Created task "${name}" in ${project || "Inbox"} (${newId})`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          success: true,
          task: {
            id: newId,
            name: name.trim(),
            project: project || "📥 Inbox",
            dueDate: dueDate || null,
            flagged: !!flagged
          }
        }));
      } catch (err) {
        console.error(`[${new Date().toLocaleTimeString()}] ✗ Create failed:`, err.message);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // Toggle flag endpoint
  if (req.method === "POST" && req.url === "/tasks/flag") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const { id, flagged } = JSON.parse(body || "{}");
        if (!id) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Task ID required" }));
          return;
        }
        const safeId = id.replace(/["\\]/g, "");
        const script = `tell application "OmniFocus"
  tell default document
    try
      set t to (first flattened task whose id is "${safeId}")
      set flagged of t to ${flagged ? "true" : "false"}
      return "ok"
    on error
      set t to (inbox task id "${safeId}")
      set flagged of t to ${flagged ? "true" : "false"}
      return "ok"
    end try
  end tell
end tell`;
        await runAppleScript(script);
        console.log(`[${new Date().toLocaleTimeString()}] ✓ Toggled flag on ${id} -> ${flagged}`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, id, flagged }));
      } catch (err) {
        console.error(`[${new Date().toLocaleTimeString()}] ✗ Flag toggle failed:`, err.message);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // ── Insights endpoint ─────────────────────────────────────────────────────
  if (req.method === "GET" && req.url.startsWith("/insights")) {
    const params = new URL(req.url, "http://localhost").searchParams;
    const startStr = params.get("start") || (() => { const d = new Date(); d.setDate(d.getDate()-7); return d.toISOString().slice(0,10); })();
    const endStr   = params.get("end")   || new Date().toISOString().slice(0,10);
    const startMs  = new Date(startStr + "T00:00:00").getTime();
    const endMs    = new Date(endStr   + "T23:59:59").getTime();

    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "ANTHROPIC_API_KEY not set. Start bridge with: ANTHROPIC_API_KEY=your_key node of-bridge.js" }));
      return;
    }

    console.log(`[${new Date().toLocaleTimeString()}] Generating insights for ${startStr} → ${endStr}`);

    try {
      // Find all JSONL conversation files
      const projectsDir = path.join(os.homedir(), ".claude", "projects");
      const jsonlFiles = [];
      function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name.endsWith(".jsonl")) jsonlFiles.push(full);
        }
      }
      walk(projectsDir);

      // Extract user messages within date range
      const messages = [];
      for (const file of jsonlFiles) {
        const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
        for (const line of lines) {
          try {
            const obj = JSON.parse(line);
            if (obj.type !== "user") continue;
            const ts = new Date(obj.timestamp).getTime();
            if (ts < startMs || ts > endMs) continue;
            const content = obj.message?.content;
            if (!content) continue;
            const text = typeof content === "string" ? content
              : Array.isArray(content) ? content.filter(b => b.type === "text").map(b => b.text).join(" ")
              : "";
            const clean = text.replace(/\s+/g, " ").trim();
            if (clean.length > 20) messages.push({ ts: obj.timestamp, text: clean.slice(0, 800) });
          } catch {}
        }
      }

      messages.sort((a, b) => new Date(a.ts) - new Date(b.ts));
      console.log(`[${new Date().toLocaleTimeString()}] Found ${messages.length} user messages in range`);

      if (messages.length === 0) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ themes: [], trends: [], summary: "No conversations found in this date range.", messageCount: 0 }));
        return;
      }

      // Build prompt — cap at ~60k chars
      const combined = messages.map(m => `[${m.ts.slice(0,10)}] ${m.text}`).join("\n");
      const capped = combined.slice(-60000);

      const prompt = `You are analyzing a person's Claude AI conversation history to surface insights about their thinking, goals, and patterns.

Date range: ${startStr} to ${endStr}
Total messages: ${messages.length}

Conversation excerpts (user messages only):
${capped}

Analyze this and return a JSON object with exactly this structure:
{
  "summary": "2-3 sentence overview of what dominated this person's thinking this week",
  "themes": [
    { "name": "theme name", "description": "1-2 sentences", "color": "one of: #4ADE80 #38bdf8 #F87171 #FB923C #FBBF24 #A78BFA #F472B6 #34D399", "messageCount": N, "examples": ["brief example 1", "brief example 2"] }
  ],
  "pillars": [
    { "name": "pillar name (e.g. Finance, Business, Health, Work, Learning, Personal)", "percentage": N, "color": "hex" }
  ],
  "trends": [
    { "observation": "one concrete pattern or shift you noticed", "type": "positive|neutral|watch" }
  ],
  "topQuestions": ["the 3 most telling questions this person is wrestling with"]
}

Return only valid JSON, no markdown.`;

      const claudeRes = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "claude-haiku-4-5-20251001",
          max_tokens: 2000,
          messages: [{ role: "user", content: prompt }],
        }),
      });

      const claudeData = await claudeRes.json();
      if (!claudeRes.ok) throw new Error(claudeData.error?.message || "Claude API error");

      const raw = claudeData.content?.[0]?.text || "{}";
      const insights = JSON.parse(stripJsonFence(raw));
      insights.messageCount = messages.length;
      insights.dateRange = { start: startStr, end: endStr };

      console.log(`[${new Date().toLocaleTimeString()}] ✓ Insights generated (${insights.themes?.length || 0} themes)`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(insights));
    } catch (err) {
      console.error(`[${new Date().toLocaleTimeString()}] ✗ Insights error:`, err.message);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // ── Financial advice endpoint ─────────────────────────────────────────────
  if (req.method === "POST" && req.url === "/financial-advice") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const {
          debts = [],
          startBal = 0,
          debtMonthly = 0,
          cfBudget = 0,
          forecasts = {},
          cashZeroDate = null,
        } = JSON.parse(body || "{}");

        const apiKey = process.env.ANTHROPIC_API_KEY;
        if (!apiKey) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "ANTHROPIC_API_KEY not set" }));
          return;
        }

        const totalDebt = debts.reduce((s, d) => s + (d.balance || 0), 0);
        const debtLines = debts
          .filter(d => (d.balance || 0) > 0)
          .sort((a, b) => b.balance - a.balance)
          .map(d => `- ${d.name}: $${(d.balance || 0).toFixed(2)} at ${d.apr}% APR, $${d.minPayment}/mo min`)
          .join("\n");

        const prompt = `You are a direct, no-fluff personal finance advisor. Analyze this financial snapshot and return prioritized, actionable advice. Be specific — name actual accounts, amounts, and dates where relevant.

DEBTS (sorted by balance):
${debtLines}
Total debt: $${totalDebt.toFixed(2)}
Monthly debt payments: $${debtMonthly.toFixed(2)}

CASH FLOW:
Current balance: $${startBal.toFixed(2)}
Monthly spending budget: $${cfBudget.toFixed(2)}
End of today: ${forecasts?.eod != null ? "$" + forecasts.eod.toFixed(2) : "unknown"}
End of week (${forecasts?.eowLabel || "this week"}): ${forecasts?.eow != null ? "$" + forecasts.eow.toFixed(2) : "outside forecast window"}
End of month (${forecasts?.eomLabel || "this month"}): ${forecasts?.eom != null ? "$" + forecasts.eom.toFixed(2) : "outside forecast window"}
${cashZeroDate ? `⚠ Balance goes NEGATIVE on ${cashZeroDate} — this is urgent` : "Balance stays positive through the forecast window"}

Return JSON only, no markdown, no code fences:
{
  "summary": "2-3 direct sentences: honest assessment of their situation and the single most important thing to focus on right now",
  "freeFlow": <number: estimated monthly discretionary cash after all known debt payments and budget commitments — can be negative>,
  "debtFocus": "<one sentence: which specific debt to attack hardest right now and the exact reason why>",
  "immediate": ["specific action 1 (do today or this week)", "action 2", "action 3"],
  "thisMonth": ["specific thing to do or avoid this month 1", "thing 2"],
  "watchOut": ["specific risk or pattern to watch 1", "risk 2"]
}`;

        console.log(`[${new Date().toLocaleTimeString()}] Generating financial advice...`);
        const claudeRes = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "claude-haiku-4-5-20251001",
            max_tokens: 1000,
            messages: [{ role: "user", content: prompt }],
          }),
        });

        const claudeData = await claudeRes.json();
        if (!claudeRes.ok) throw new Error(claudeData.error?.message || "Claude API error");

          const advice = JSON.parse(stripJsonFence(claudeData.content?.[0]?.text || "{}"));
        console.log(`[${new Date().toLocaleTimeString()}] ✓ Financial advice generated`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(advice));
      } catch (err) {
        console.error(`[${new Date().toLocaleTimeString()}] ✗ Financial advice error:`, err.message);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // ── Executive Weekly Digest endpoint ──────────────────────────────────────
  if (req.method === "POST" && req.url === "/digest/weekly") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const {
          ofTasks = [],
          startBal = 0,
          runwayBasis = "checking",
          cfBudget = 6500,
          debts = [],
          debtMonthly = 0,
          priorities = [],
          weeklyNotes = {},
        } = JSON.parse(body || "{}");

        const apiKey = process.env.ANTHROPIC_API_KEY;

        const totalDebt = debts.reduce((s, d) => s + (parseFloat(d.balance) || 0), 0);
        const openTasksCount = ofTasks.length;
        const dueSoonTasks = ofTasks.filter(t => t.dueDate).length;
        const flaggedCount = ofTasks.filter(t => t.flagged).length;

        // If no API key, provide high-fidelity algorithmic executive summary
        if (!apiKey) {
          console.log(`[${new Date().toLocaleTimeString()}] Generating rule-based Weekly Digest (no ANTHROPIC_API_KEY)`);
          const fallbackDigest = {
            executiveSummary: [
              `Liquid runway is anchored on ${runwayBasis} balance at $${Math.round(startBal).toLocaleString()}, with $${Math.round(debtMonthly).toLocaleString()}/mo committed to debt payoff.`,
              `Execution engine has ${openTasksCount} active tasks across your pillars (${flaggedCount} flagged, ${dueSoonTasks} scheduled with due dates).`,
              `Monthly target budget cap is set at $${Math.round(cfBudget).toLocaleString()}, keeping debt elimination and venture execution aligned.`
            ],
            burnAudit: `Current liquid cash of $${Math.round(startBal).toLocaleString()} covers ~$${Math.round(debtMonthly).toLocaleString()} in debt velocity plus $${Math.round(cfBudget).toLocaleString()} in budget cap.`,
            recommendedCommitments: [
              {
                pillar: "Career & Ventures",
                commitment: priorities[0]?.name ? `Advance '${priorities[0].name}' key milestone` : "Execute high-leverage forward milestone"
              },
              {
                pillar: "Financial Runway",
                commitment: `Protect $${Math.round(startBal).toLocaleString()} liquid buffer & execute $${Math.round(debtMonthly).toLocaleString()} debt allocation`
              },
              {
                pillar: "Operations & Health",
                commitment: `Tackle ${flaggedCount} flagged tasks and maintain Sunday review cadence`
              }
            ],
            source: "algorithmic-fallback"
          };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(fallbackDigest));
          return;
        }

        console.log(`[${new Date().toLocaleTimeString()}] Requesting Claude AI Weekly Executive Digest...`);
        const prompt = `You are DorianOS Chief of Staff. Synthesize an executive weekly operational digest for a high-performing founder/engineer.

Context:
- Liquid Runway: $${Math.round(startBal)} (basis: ${runwayBasis})
- Monthly Budget Target: $${Math.round(cfBudget)}
- Total Debt: $${Math.round(totalDebt)} across ${debts.length} accounts, Monthly Debt Payoff: $${Math.round(debtMonthly)}
- Active Tasks: ${openTasksCount} total (${flaggedCount} flagged, ${dueSoonTasks} with due dates)
- Top 3 Priorities: ${priorities.slice(0, 3).map(p => p.name || p.title).join(", ") || "None set"}
- User's Raw Review Notes:
  - Top 1: ${weeklyNotes.topCommitment1 || "N/A"}
  - Top 2: ${weeklyNotes.topCommitment2 || "N/A"}
  - Top 3: ${weeklyNotes.topCommitment3 || "N/A"}
  - Win: ${weeklyNotes.win || "N/A"}
  - Blocker: ${weeklyNotes.blocker || "N/A"}

Respond with a JSON object in this format:
{
  "executiveSummary": [
    "Punchy bullet 1 summarizing state of financial runway and debt pace",
    "Punchy bullet 2 summarizing task velocity and execution risks",
    "Punchy bullet 3 summarizing the highest-leverage strategic lever"
  ],
  "burnAudit": "1-2 concise sentences analyzing burn, runway sustainability, and buffer health",
  "recommendedCommitments": [
    { "pillar": "Pillar Name", "commitment": "Concrete single-sentence commitment" },
    { "pillar": "Pillar Name", "commitment": "Concrete single-sentence commitment" },
    { "pillar": "Pillar Name", "commitment": "Concrete single-sentence commitment" }
  ]
}

Return ONLY valid JSON. No conversational text or markdown code fences.`;

        const claudeRes = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "claude-haiku-4-5-20251001",
            max_tokens: 1200,
            messages: [{ role: "user", content: prompt }],
          }),
        });

        const claudeData = await claudeRes.json();
        if (!claudeRes.ok) throw new Error(claudeData.error?.message || "Claude API error");

        const digest = JSON.parse(stripJsonFence(claudeData.content?.[0]?.text || "{}"));
        digest.source = "claude-haiku";
        console.log(`[${new Date().toLocaleTimeString()}] ✓ Weekly Executive Digest generated`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(digest));
      } catch (err) {
        console.error(`[${new Date().toLocaleTimeString()}] ✗ Weekly Digest error:`, err.message);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 404
  res.writeHead(404); res.end("Not found");
});

// ─── Obsidian task routes ─────────────────────────────────────────────────────
// Same request/response shapes as the OmniFocus routes, so the app doesn't care which is live.
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); } catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

async function handleObsidianRoute(req, res) {
  const route = `${req.method} ${req.url}`;
  const log = (msg) => console.log(`[${new Date().toLocaleTimeString()}] ${msg}`);
  try {
    switch (route) {
      case "GET /tasks": {
        const { tasks } = vault.readVault(OBSIDIAN_VAULT);
        log(`✓ Returned ${tasks.length} open tasks from Obsidian`);
        sendJson(res, 200, { success: true, tasks });
        return true;
      }
      case "GET /history": {
        const history = vault.readTaskHistory(OBSIDIAN_VAULT);
        log(`✓ Returned ${history.tasks.length} tasks of history from Obsidian`);
        sendJson(res, 200, { success: true, ...history });
        return true;
      }
      case "GET /projects": {
        const { projects } = vault.readVault(OBSIDIAN_VAULT);
        sendJson(res, 200, { success: true, projects });
        return true;
      }
      case "POST /sync": {
        const { changes } = await readJsonBody(req);
        if (!Array.isArray(changes) || changes.length === 0) {
          sendJson(res, 400, { error: "No changes provided" });
          return true;
        }
        const synced = vault.updateTasks(OBSIDIAN_VAULT, changes);
        log(`✓ Wrote ${synced} change(s) to Obsidian`);
        sendJson(res, 200, { success: true, synced });
        return true;
      }
      case "POST /tasks/complete": {
        const { id, name } = await readJsonBody(req);
        if (!id) { sendJson(res, 400, { error: "Task ID required" }); return true; }
        vault.updateTasks(OBSIDIAN_VAULT, [{ id, name, complete: true }]);
        log(`✓ Completed ${id}`);
        sendJson(res, 200, { success: true, id });
        return true;
      }
      case "POST /tasks/flag": {
        const { id, name, flagged } = await readJsonBody(req);
        if (!id) { sendJson(res, 400, { error: "Task ID required" }); return true; }
        vault.updateTasks(OBSIDIAN_VAULT, [{ id, name, flagged: !!flagged }]);
        sendJson(res, 200, { success: true, id, flagged: !!flagged });
        return true;
      }
      case "POST /tasks/create": {
        const body = await readJsonBody(req);
        if (!body.name || !body.name.trim()) { sendJson(res, 400, { error: "Task name required" }); return true; }
        const task = vault.createTask(OBSIDIAN_VAULT, body);
        log(`✓ Created "${task.name}" in ${task.project}`);
        sendJson(res, 200, { success: true, task });
        return true;
      }
      case "POST /projects/note":
        sendJson(res, 501, { error: "Project notes live in Obsidian now: edit the note there." });
        return true;
      default:
        return false;
    }
  } catch (err) {
    console.error(`[${new Date().toLocaleTimeString()}] ✗ ${route} failed:`, err.message);
    sendJson(res, 500, { error: err.message });
    return true;
  }
}

server.listen(PORT, "127.0.0.1", () => {
  console.log(`
╔═══════════════════════════════════════════╗
║   Dorian OS — Task Bridge v1.2.0         ║
║   Listening on http://localhost:${PORT}      ║
╚═══════════════════════════════════════════╝

Endpoints:
  GET  /health           — status check
  GET  /tasks            — pull open tasks (${TASK_SOURCE === "obsidian" ? "Obsidian: " + OBSIDIAN_VAULT : "OmniFocus"})
  POST /sync             — push date changes back
  GET  /insights?start=  — generate AI insights from Claude conversations

Ready. Waiting for requests...
Press Ctrl+C to stop.
`);
});

server.on("error", err => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Is the bridge already running?`);
  } else {
    console.error("Server error:", err);
  }
  process.exit(1);
});
