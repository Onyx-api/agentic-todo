const elements = Object.fromEntries(
  [
    "task-count", "focus-title", "today-label", "task-list", "empty-state", "list-footer",
    "add-task-form", "new-task", "clear-completed", "focus-empty", "focus-pick-task",
    "focus-active", "active-title", "close-focus", "progress-value", "progress-bar",
    "step-list", "add-step-toggle", "add-step-form", "new-step", "complete-task",
    "task-notes-details", "task-notes", "task-notes-status",
    "task-schedule-details", "task-schedule-badge", "schedule-mode", "schedule-once-wrap",
    "schedule-once-at", "schedule-time-wrap", "schedule-time", "schedule-day-wrap",
    "schedule-day", "schedule-prompt-wrap", "schedule-prompt", "task-auto-complete",
    "save-schedule", "schedule-status",
    "preferences-form", "preferences-input", "preferences-status",
    "enable-notifications", "notification-status",
    "mobile-back", "mobile-brand", "mobile-title", "mobile-tab-bar", "mobile-focus-dot",
    "task-agent-card", "run-task-label", "run-header-meta", "agent-status-dot",
    "coach-body", "autonomous-run", "run-status-text", "run-reply", "run-log",
    "run-log-count", "run-log-list", "tool-results", "pending-actions", "run-controls",
    "check-now-run", "cancel-run", "agent-error", "run-answer-form", "run-answer",
    "send-message", "auth-gate", "auth-error", "app-shell", "account-email",
    "sign-out", "google-status", "connect-google", "disconnect-google",
  ].map((id) => [id, document.getElementById(id)]),
);

const legacyStorageKey = "agentic-todo.tasks.v1";
const livePollStatuses = new Set(["queued", "running", "waiting_approval"]);
const activeRunStatuses = new Set(["queued", "running", "waiting_approval", "needs_input", "waiting"]);
const notifyStatuses = new Set(["waiting_approval", "needs_input", "completed", "failed"]);
const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

let tasks = [];
let activeId = null;
let isSending = false;
let saveQueue = Promise.resolve();
let currentRun = null;
let runsByTask = new Map();
let runPollTimer = null;
let notesSaveTimer = null;
let populatedFocusTaskId = null;
let lastRenderedActionsKey = "";
let lastRenderedToolsKey = "";
let lastRenderedLogKey = "";
let hasLoadedRunsOnce = false;
const lastKnownRunStatus = new Map();

function localTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function isMobileViewport() {
  return window.matchMedia("(max-width: 840px)").matches;
}

function setMobileTab(tab) {
  document.body.dataset.mobileTab = tab;
  elements["mobile-tab-bar"].querySelectorAll("[data-tab]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.tab === tab);
  });
  updateMobileHeader();
  if (isMobileViewport()) window.scrollTo({ top: 0, behavior: "instant" });
}

function updateMobileHeader() {
  const tab = document.body.dataset.mobileTab || "tasks";
  const task = currentTask();
  const showBack = tab === "focus" && Boolean(task);
  elements["mobile-back"].hidden = !showBack;
  elements["mobile-brand"].hidden = showBack;
  if (tab === "settings") {
    elements["mobile-title"].textContent = "Settings";
  } else {
    elements["mobile-title"].innerHTML = 'focus<span class="brand-dot">.</span>';
  }
}

function reportError(error) {
  elements["agent-error"].textContent = error.message || "Something went wrong.";
  elements["agent-error"].hidden = false;
}

function clearError() {
  elements["agent-error"].hidden = true;
  elements["agent-error"].textContent = "";
}

function saveTasks() {
  const snapshot = JSON.stringify(tasks);
  const pendingSave = saveQueue.catch(() => {}).then(async () => {
    const response = await fetch("/api/tasks", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tasks: JSON.parse(snapshot) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not save your tasks.");
  });
  saveQueue = pendingSave;
  return pendingSave;
}

function persistTasks() {
  const pending = saveTasks();
  pending.catch(reportError);
  return pending;
}

function makeId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function currentTask() {
  return tasks.find((task) => task.id === activeId && !task.done) || null;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function formatClock(timestamp) {
  if (!timestamp) return "";
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(timestamp));
}

function pad2(num) {
  return String(num).padStart(2, "0");
}

function timestampToLocalInput(timestamp) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function isoToLocalInput(isoString) {
  if (!isoString) return "";
  const ms = Date.parse(isoString);
  return Number.isFinite(ms) ? timestampToLocalInput(ms) : "";
}

function localInputToOffsetIso(localValue) {
  if (!localValue) return "";
  const date = new Date(localValue);
  if (Number.isNaN(date.getTime())) return localValue;
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hh = pad2(Math.floor(abs / 60));
  const mm = pad2(abs % 60);
  const base = localValue.length === 16 ? `${localValue}:00` : localValue;
  return `${base}${sign}${hh}:${mm}`;
}

function todayLocalDateKey() {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function scheduleSummary(task) {
  const schedule = task?.schedule;
  if (!schedule || schedule.mode === "none") return task?.autoComplete ? "Auto-complete" : "";
  if (schedule.mode === "once" && schedule.runAt) {
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(schedule.runAt));
  }
  if (schedule.mode === "daily") return `Daily · ${schedule.time || "08:00"}`;
  if (schedule.mode === "weekdays") return `Weekdays · ${schedule.time || "08:00"}`;
  if (schedule.mode === "weekly") return `${dayNames[schedule.dayOfWeek ?? 1]} · ${schedule.time || "08:00"}`;
  return "";
}

function runBadgeInfo(run) {
  if (!run) return null;
  if (run.status === "queued" || run.status === "running") return { label: "Working", cls: "is-working" };
  if (run.status === "waiting_approval") return { label: "Approve", cls: "is-approval" };
  if (run.status === "needs_input") return { label: "Needs you", cls: "is-input" };
  if (run.status === "waiting") return { label: "Waiting", cls: "is-waiting" };
  if (run.status === "failed") return { label: "Error", cls: "is-failed" };
  return null;
}

function updateNotificationControls() {
  const supported = "Notification" in window;
  if (!supported) {
    elements["enable-notifications"].hidden = true;
    elements["notification-status"].textContent = "Not supported in this browser";
    return;
  }
  if (Notification.permission === "granted") {
    elements["enable-notifications"].hidden = true;
    elements["notification-status"].textContent = "Alerts enabled";
  } else if (Notification.permission === "denied") {
    elements["enable-notifications"].hidden = true;
    elements["notification-status"].textContent = "Blocked in browser settings";
  } else {
    elements["enable-notifications"].hidden = false;
    elements["notification-status"].textContent = "";
  }
}

function maybeNotifyRunChange(run) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const task = tasks.find((item) => item.id === run.taskId);
  const title = task ? task.title : "Task agent";
  const bodies = {
    waiting_approval: "Approval needed before making a Google change.",
    needs_input: run.reply || "The agent has a question for you.",
    completed: run.reply || "Agent run finished.",
    failed: run.error || "Agent run stopped with an error.",
  };
  const body = bodies[run.status];
  if (!body) return;
  try {
    const notification = new Notification(title, {
      body: body.slice(0, 180),
      tag: `focus-run-${run.id}-${run.status}`,
    });
    notification.onclick = () => {
      window.focus();
      if (task && !task.done) setFocus(task.id);
      notification.close();
    };
  } catch {
    // Ignore notification errors in restricted browser contexts.
  }
}

function updateScheduleFieldVisibility() {
  const mode = elements["schedule-mode"].value;
  elements["schedule-once-wrap"].hidden = mode !== "once";
  elements["schedule-time-wrap"].hidden = !["daily", "weekdays", "weekly"].includes(mode);
  elements["schedule-day-wrap"].hidden = mode !== "weekly";
  elements["schedule-prompt-wrap"].hidden = mode === "none";
}

function populateFocusEditors(task) {
  populatedFocusTaskId = task ? task.id : null;
  if (!task) return;
  elements["task-notes"].value = task.notes || "";
  elements["task-notes-status"].textContent = task.notes?.trim() ? "Added" : "";
  elements["task-notes-details"].open = Boolean(task.notes?.trim());

  const schedule = task.schedule || { mode: "none" };
  elements["schedule-mode"].value = schedule.mode || "none";
  elements["schedule-once-at"].value = schedule.runAt ? timestampToLocalInput(schedule.runAt) : "";
  elements["schedule-time"].value = schedule.time || "08:00";
  elements["schedule-day"].value = String(schedule.dayOfWeek ?? 1);
  elements["schedule-prompt"].value = schedule.prompt || "";
  elements["task-auto-complete"].checked = Boolean(task.autoComplete);
  elements["task-schedule-badge"].textContent = scheduleSummary(task);
  elements["schedule-status"].textContent = "";
  updateScheduleFieldVisibility();
}

function render() {
  const active = currentTask();
  elements["task-count"].textContent = String(tasks.filter((task) => !task.done).length);
  elements["focus-title"].textContent = active ? active.title : "Nothing yet";
  elements["empty-state"].hidden = tasks.length > 0;
  elements["list-footer"].hidden = tasks.length === 0;
  elements["focus-empty"].hidden = Boolean(active);
  elements["focus-active"].hidden = !active;
  elements["close-focus"].hidden = !active;
  elements["task-agent-card"].hidden = !active;

  let anyAttention = false;
  elements["task-list"].innerHTML = tasks.map((task) => {
    const activeClass = task.id === activeId ? " is-active" : "";
    const doneClass = task.done ? " is-done" : "";
    const stepCount = task.steps?.length || 0;
    const run = !task.done ? runsByTask.get(task.id) : null;
    if (run && (run.status === "waiting_approval" || run.status === "needs_input")) anyAttention = true;
    const badge = runBadgeInfo(run);
    const sched = !task.done && task.schedule && task.schedule.mode !== "none" ? scheduleSummary(task) : "";
    const badgeHtml = badge
      ? `<span class="task-agent-badge ${badge.cls}">${badge.label}</span>`
      : sched
        ? `<span class="task-agent-badge is-scheduled">${escapeHtml(sched)}</span>`
        : "";
    const metaText = task.done
      ? "Done"
      : task.id === activeId
        ? "In focus"
        : stepCount
          ? `${stepCount} ${stepCount === 1 ? "step" : "steps"}`
          : "Open";
    return `<div class="task-row${activeClass}${doneClass}">
      <button class="task-open" type="button" data-action="${task.done ? "reopen" : "focus"}" data-id="${escapeHtml(task.id)}" aria-label="${task.done ? "Reopen" : "Focus on"} ${escapeHtml(task.title)}">${task.done ? "✓" : ""}</button>
      <button class="task-name" type="button" data-action="${task.done ? "reopen" : "focus"}" data-id="${escapeHtml(task.id)}">${escapeHtml(task.title)}</button>
      ${badgeHtml}
      <span class="task-meta">${metaText}</span>
      <button class="delete-task" type="button" data-action="delete" data-id="${escapeHtml(task.id)}" aria-label="Delete ${escapeHtml(task.title)}">×</button>
    </div>`;
  }).join("");

  elements["mobile-focus-dot"].hidden = !anyAttention;
  updateMobileHeader();

  if (active) {
    const completed = active.steps.filter((step) => step.done).length;
    const total = active.steps.length;
    elements["active-title"].textContent = active.title;
    elements["progress-value"].textContent = `${completed} of ${total} done`;
    elements["progress-bar"].style.width = total ? `${Math.round(completed / total * 100)}%` : "0%";
    elements["step-list"].innerHTML = active.steps.map((step) => `
      <div class="step-row${step.done ? " done" : ""}">
        <button class="step-check" type="button" data-action="toggle-step" data-id="${escapeHtml(step.id)}" aria-label="${step.done ? "Reopen" : "Complete"} ${escapeHtml(step.title)}">${step.done ? "✓" : ""}</button>
        <span>${escapeHtml(step.title)}</span>
      </div>`).join("");
    if (populatedFocusTaskId !== active.id) populateFocusEditors(active);
    else elements["task-schedule-badge"].textContent = scheduleSummary(active);
  } else {
    populatedFocusTaskId = null;
  }
}

function resetTaskAgentView() {
  lastRenderedActionsKey = "";
  lastRenderedToolsKey = "";
  lastRenderedLogKey = "";
  elements["tool-results"].replaceChildren();
  elements["pending-actions"].replaceChildren();
  elements["run-log-list"].replaceChildren();
  elements["run-log"].hidden = true;
  elements["run-log"].open = false;
  clearError();
}

function setFocus(id, { switchTab = true } = {}) {
  activeId = id;
  tasks = tasks.map((task) => ({ ...task, active: task.id === id }));
  persistTasks();
  resetTaskAgentView();
  populatedFocusTaskId = null;
  render();
  const task = currentTask();
  renderRun(task ? runsByTask.get(task.id) || null : null);
  if (switchTab && isMobileViewport()) {
    setMobileTab(task ? "focus" : "tasks");
  }
  refreshRuns().catch(reportError);
}

elements["mobile-tab-bar"].addEventListener("click", (event) => {
  const button = event.target.closest("[data-tab]");
  if (button) setMobileTab(button.dataset.tab);
});

elements["mobile-back"].addEventListener("click", () => setMobileTab("tasks"));
elements["focus-pick-task"].addEventListener("click", () => setMobileTab("tasks"));

elements["add-task-form"].addEventListener("submit", (event) => {
  event.preventDefault();
  const title = elements["new-task"].value.trim();
  if (!title) return;
  const task = { id: makeId(), title, done: false, active: false, notes: "", autoComplete: false, schedule: null, steps: [] };
  tasks.unshift(task);
  elements["new-task"].value = "";
  if (!currentTask() && !isMobileViewport()) setFocus(task.id);
  else {
    persistTasks();
    render();
  }
});

elements["task-list"].addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  const task = tasks.find((item) => item.id === id);
  if (!task) return;
  if (action === "focus" && !task.done) setFocus(id);
  if (action === "reopen") {
    task.done = false;
    setFocus(id);
  }
  if (action === "delete") {
    tasks = tasks.filter((item) => item.id !== id);
    if (activeId === id) {
      activeId = null;
      resetTaskAgentView();
      renderRun(null);
    }
    persistTasks();
    render();
  }
});

elements["close-focus"].addEventListener("click", () => setFocus(null));

elements["clear-completed"].addEventListener("click", () => {
  tasks = tasks.filter((task) => !task.done);
  persistTasks();
  render();
});

elements["add-step-toggle"].addEventListener("click", () => {
  elements["add-step-form"].hidden = !elements["add-step-form"].hidden;
  if (!elements["add-step-form"].hidden) elements["new-step"].focus();
});

elements["add-step-form"].addEventListener("submit", (event) => {
  event.preventDefault();
  const title = elements["new-step"].value.trim();
  const task = currentTask();
  if (!title || !task) return;
  task.steps.push({ id: makeId(), title, done: false });
  elements["new-step"].value = "";
  elements["add-step-form"].hidden = true;
  persistTasks();
  render();
});

elements["step-list"].addEventListener("click", (event) => {
  const button = event.target.closest('[data-action="toggle-step"]');
  const task = currentTask();
  if (!button || !task) return;
  const step = task.steps.find((item) => item.id === button.dataset.id);
  if (!step) return;
  step.done = !step.done;
  persistTasks();
  render();
});

function saveActiveNotesNow() {
  const task = currentTask();
  if (!task) return;
  const value = elements["task-notes"].value;
  if ((task.notes || "") === value) return;
  task.notes = value;
  elements["task-notes-status"].textContent = "Saving…";
  saveTasks()
    .then(() => {
      elements["task-notes-status"].textContent = value.trim() ? "Saved" : "";
    })
    .catch((error) => {
      elements["task-notes-status"].textContent = "Save failed";
      reportError(error);
    });
}

elements["task-notes"].addEventListener("input", () => {
  elements["task-notes-status"].textContent = "Unsaved";
  if (notesSaveTimer) clearTimeout(notesSaveTimer);
  notesSaveTimer = setTimeout(saveActiveNotesNow, 500);
});

elements["task-notes"].addEventListener("blur", () => {
  if (notesSaveTimer) {
    clearTimeout(notesSaveTimer);
    notesSaveTimer = null;
  }
  saveActiveNotesNow();
});

elements["schedule-mode"].addEventListener("change", updateScheduleFieldVisibility);

elements["save-schedule"].addEventListener("click", async () => {
  const task = currentTask();
  if (!task) return;
  const mode = elements["schedule-mode"].value;
  const prompt = elements["schedule-prompt"].value.trim();
  const autoComplete = elements["task-auto-complete"].checked;
  const tz = localTimeZone();

  let schedule = null;
  if (mode === "once") {
    const val = elements["schedule-once-at"].value;
    const ms = val ? Date.parse(val) : NaN;
    if (!Number.isFinite(ms)) {
      elements["schedule-status"].textContent = "Pick a date & time";
      return;
    }
    schedule = { mode: "once", runAt: ms, prompt, timeZone: tz, lastRunAt: null };
  } else if (["daily", "weekdays", "weekly"].includes(mode)) {
    const time = elements["schedule-time"].value || "08:00";
    const [hh, mm] = time.split(":").map(Number);
    const now = new Date();
    const alreadyPassedToday = now.getHours() * 60 + now.getMinutes() >= hh * 60 + mm;
    schedule = {
      mode,
      time,
      dayOfWeek: Number(elements["schedule-day"].value),
      prompt,
      timeZone: tz,
      lastRunAt: task.schedule?.lastRunAt || null,
      skipDateKey: alreadyPassedToday ? todayLocalDateKey() : "",
    };
  }

  task.schedule = schedule;
  task.autoComplete = autoComplete;
  elements["schedule-status"].textContent = "Saving…";
  try {
    await saveTasks();
    elements["schedule-status"].textContent = "Saved";
    render();
  } catch (error) {
    elements["schedule-status"].textContent = "Failed";
    reportError(error);
  }
});

elements["preferences-form"].addEventListener("submit", async (event) => {
  event.preventDefault();
  const preferences = elements["preferences-input"].value;
  elements["preferences-status"].textContent = "Saving…";
  try {
    const response = await fetch("/api/preferences", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ preferences }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not save preferences.");
    elements["preferences-input"].value = result.preferences;
    elements["preferences-status"].textContent = "Saved";
    setTimeout(() => {
      if (elements["preferences-status"].textContent === "Saved") {
        elements["preferences-status"].textContent = "";
      }
    }, 2500);
  } catch (error) {
    elements["preferences-status"].textContent = error.message || "Error";
  }
});

elements["complete-task"].addEventListener("click", () => {
  const task = currentTask();
  if (!task) return;
  task.done = true;
  activeId = null;
  tasks = tasks.map((item) => ({ ...item, active: false }));
  persistTasks();
  resetTaskAgentView();
  renderRun(null);
  render();
  if (isMobileViewport()) setMobileTab("tasks");
  refreshRuns().catch(reportError);
});

elements["enable-notifications"].addEventListener("click", async () => {
  if (!("Notification" in window)) return;
  try {
    await Notification.requestPermission();
  } finally {
    updateNotificationControls();
  }
});

function renderRunLog(log = []) {
  const signature = JSON.stringify(log);
  if (signature === lastRenderedLogKey) return;
  lastRenderedLogKey = signature;

  elements["run-log-count"].textContent = String(log.length);
  elements["run-log"].hidden = log.length === 0;
  elements["run-log-list"].replaceChildren();
  for (const entry of log) {
    const li = document.createElement("li");
    const time = document.createElement("span");
    time.className = "run-log-time";
    time.textContent = formatClock(entry.at);
    const text = document.createElement("span");
    text.textContent = entry.text || "";
    li.append(time, text);
    elements["run-log-list"].append(li);
  }
}

function renderToolResults(toolResults = []) {
  const signature = JSON.stringify(toolResults);
  if (signature === lastRenderedToolsKey) return;
  lastRenderedToolsKey = signature;

  const container = elements["tool-results"];
  container.replaceChildren();
  for (const toolResult of toolResults) {
    if (toolResult.error && toolResult.action !== "gmail.search") {
      const error = document.createElement("p");
      error.className = "tool-result-error";
      error.textContent = `${toolResult.action || "Action"} could not be prepared: ${toolResult.error}`;
      container.append(error);
      continue;
    }
    if (toolResult.action !== "gmail.search") continue;
    const details = document.createElement("details");
    const messages = Array.isArray(toolResult.result?.messages) ? toolResult.result.messages : null;
    const summary = document.createElement("summary");
    summary.textContent = messages
      ? `Gmail returned ${messages.length} matching ${messages.length === 1 ? "email" : "emails"}`
      : "Gmail search did not complete";
    details.append(summary);
    if (toolResult.error) {
      const error = document.createElement("p");
      error.textContent = toolResult.error;
      details.append(error);
    } else if (messages) {
      details.open = messages.length > 0;
      for (const message of messages) {
        const article = document.createElement("article");
        article.className = "tool-result-email";
        const subject = document.createElement("strong");
        subject.textContent = message.subject || "(No subject)";
        const metadata = document.createElement("p");
        metadata.textContent = [message.from, message.date].filter(Boolean).join(" · ");
        article.append(subject, metadata);
        const snippet = message.snippet || message.body || "";
        if (snippet) {
          const preview = document.createElement("p");
          preview.textContent = snippet;
          article.append(preview);
        }
        if (message.body && message.snippet && message.body !== message.snippet) {
          const bodyDetails = document.createElement("details");
          const bodySummary = document.createElement("summary");
          bodySummary.textContent = "Show message text";
          const body = document.createElement("p");
          body.textContent = message.body;
          bodyDetails.append(bodySummary, body);
          article.append(bodyDetails);
        }
        details.append(article);
      }
    }
    container.append(details);
  }
}

function makeField(labelText, inputEl) {
  const wrap = document.createElement("label");
  wrap.className = "action-field";
  const span = document.createElement("span");
  span.textContent = labelText;
  wrap.append(span, inputEl);
  return wrap;
}

function makeInput(name, value, type = "text", placeholder = "") {
  const input = document.createElement("input");
  input.type = type;
  input.name = name;
  input.value = value ?? "";
  if (placeholder) input.placeholder = placeholder;
  return input;
}

function makeTextarea(name, value, rows = 3, placeholder = "") {
  const area = document.createElement("textarea");
  area.name = name;
  area.rows = rows;
  area.value = value ?? "";
  if (placeholder) area.placeholder = placeholder;
  return area;
}

function actionKindLabel(action) {
  const map = {
    "gmail.send": action.arguments?.draft ? "Gmail Draft" : "Send Email",
    "calendar.create": "Calendar Event",
    "drive.create": "Drive File",
    "docs.create": "New Google Doc",
    "docs.append": "Append to Doc",
    "sheets.write": "Google Sheets",
  };
  return map[action.name] || action.name;
}

function buildEditableActionFields(action) {
  const container = document.createElement("div");
  container.className = "action-editor";
  const args = action.arguments || {};

  if (action.name === "gmail.send") {
    if (args.threadId) {
      const note = document.createElement("div");
      note.className = "action-thread-note";
      note.textContent = "Replying inside existing Gmail thread";
      container.append(note);
    }
    container.append(
      makeField("To", makeInput("to", args.to)),
      makeField("Subject", makeInput("subject", args.subject)),
      makeField("Message", makeTextarea("body", args.body, 4)),
    );
    const draftLabel = document.createElement("label");
    draftLabel.className = "checkbox-row";
    const draftBox = document.createElement("input");
    draftBox.type = "checkbox";
    draftBox.name = "draft";
    draftBox.checked = Boolean(args.draft);
    const draftText = document.createElement("span");
    draftText.textContent = "Save as Gmail draft instead of sending";
    draftLabel.append(draftBox, draftText);
    container.append(draftLabel);
    return container;
  }

  if (action.name === "calendar.create") {
    const timeGrid = document.createElement("div");
    timeGrid.className = "action-time-grid";
    timeGrid.append(
      makeField("Start", makeInput("start", isoToLocalInput(args.start), "datetime-local")),
      makeField("End", makeInput("end", isoToLocalInput(args.end), "datetime-local")),
    );
    container.append(
      makeField("Event title", makeInput("title", args.title)),
      timeGrid,
      makeField("Location", makeInput("location", args.location || "", "text", "Optional location")),
      makeField("Guests (sends invites)", makeInput("attendees", Array.isArray(args.attendees) ? args.attendees.join(", ") : "", "text", "Optional comma-separated emails")),
      makeField("Description", makeTextarea("description", args.description || "", 2, "Optional notes")),
    );
    return container;
  }

  if (action.name === "drive.create") {
    container.append(
      makeField("File name", makeInput("name", args.name)),
      makeField("Content", makeTextarea("content", args.content, 4)),
    );
    return container;
  }

  if (action.name === "docs.create") {
    container.append(
      makeField("Document title", makeInput("title", args.title)),
      makeField("Text", makeTextarea("text", args.text, 4)),
    );
    return container;
  }

  if (action.name === "docs.append") {
    container.append(
      makeField("Document ID", makeInput("documentId", args.documentId)),
      makeField("Text to append", makeTextarea("text", args.text, 4)),
    );
    return container;
  }

  container.append(
    makeField("Spreadsheet ID", makeInput("spreadsheetId", args.spreadsheetId)),
    makeField("Range", makeInput("range", args.range)),
    makeField("Rows (JSON)", makeTextarea("values", JSON.stringify(args.values || [], null, 2), 3)),
  );
  return container;
}

function collectEditedActionArguments(card) {
  const actionName = card.dataset.actionName;
  const original = JSON.parse(card.dataset.originalArgs || "{}");
  const getVal = (name) => card.querySelector(`[name="${name}"]`)?.value ?? "";

  if (actionName === "gmail.send") {
    const next = {
      to: getVal("to").trim(),
      subject: getVal("subject").trim(),
      body: getVal("body"),
    };
    if (original.threadId) next.threadId = original.threadId;
    if (original.inReplyTo) next.inReplyTo = original.inReplyTo;
    if (card.querySelector('[name="draft"]')?.checked) next.draft = true;
    return next;
  }
  if (actionName === "calendar.create") {
    const startRaw = getVal("start");
    const endRaw = getVal("end");
    const attendeesRaw = getVal("attendees").trim();
    const next = {
      title: getVal("title").trim(),
      start: startRaw ? localInputToOffsetIso(startRaw) : original.start,
      end: endRaw ? localInputToOffsetIso(endRaw) : original.end,
      description: getVal("description"),
    };
    const location = getVal("location").trim();
    if (location) next.location = location;
    if (attendeesRaw) {
      next.attendees = attendeesRaw.split(",").map((s) => s.trim()).filter(Boolean);
    }
    return next;
  }
  if (actionName === "drive.create") {
    return { name: getVal("name").trim(), content: getVal("content") };
  }
  if (actionName === "docs.create") {
    return { title: getVal("title").trim(), text: getVal("text") };
  }
  if (actionName === "docs.append") {
    return { documentId: getVal("documentId").trim(), text: getVal("text") };
  }
  return {
    spreadsheetId: getVal("spreadsheetId").trim(),
    range: getVal("range").trim(),
    values: JSON.parse(getVal("values") || "[]"),
  };
}

function renderActions(actions) {
  const signature = JSON.stringify(actions.map((a) => [a.id, a.status, a.result, a.arguments]));
  if (signature === lastRenderedActionsKey) return;
  lastRenderedActionsKey = signature;

  const container = elements["pending-actions"];
  container.replaceChildren();
  for (const action of actions) {
    const card = document.createElement("section");
    card.className = `pending-action is-${action.status}`;
    card.dataset.actionName = action.name;
    card.dataset.originalArgs = JSON.stringify(action.arguments || {});

    const header = document.createElement("div");
    header.className = "pending-action-header";
    const kind = document.createElement("span");
    kind.className = "action-kind-pill";
    kind.textContent = actionKindLabel(action);
    const status = document.createElement("span");
    status.className = "pending-action-status";
    status.textContent = action.status === "pending" ? "Approval required" : action.status;
    header.append(kind, status);

    const title = document.createElement("strong");
    title.className = "pending-action-title";
    title.textContent = action.summary;
    card.append(header, title);

    if (action.status === "pending") {
      card.append(buildEditableActionFields(action));

      const buttonRow = document.createElement("div");
      buttonRow.className = "pending-action-buttons";

      const approve = document.createElement("button");
      approve.type = "button";
      approve.className = "action-approve";
      approve.textContent = "Approve & run";
      approve.dataset.actionId = action.id;
      approve.dataset.decision = "approve";

      const approveComplete = document.createElement("button");
      approveComplete.type = "button";
      approveComplete.className = "action-approve-complete";
      approveComplete.textContent = "Approve & complete";
      approveComplete.dataset.actionId = action.id;
      approveComplete.dataset.decision = "approve-complete";

      const correct = document.createElement("button");
      correct.type = "button";
      correct.className = "action-secondary";
      correct.textContent = "Ask AI to revise";
      correct.dataset.correctToggle = action.id;

      const reject = document.createElement("button");
      reject.type = "button";
      reject.className = "action-secondary";
      reject.textContent = "Reject";
      reject.dataset.actionId = action.id;
      reject.dataset.decision = "reject";

      buttonRow.append(approve, approveComplete, correct, reject);

      const correctionForm = document.createElement("form");
      correctionForm.className = "action-correction-form";
      correctionForm.hidden = true;
      correctionForm.dataset.correctionFor = action.id;
      const correction = document.createElement("textarea");
      correction.required = true;
      correction.maxLength = 2000;
      correction.rows = 2;
      correction.placeholder = "Tell the agent how to revise this proposal…";
      correction.setAttribute("aria-label", "Correction instructions");
      const submitCorrection = document.createElement("button");
      submitCorrection.type = "submit";
      submitCorrection.textContent = "Send revision";
      correctionForm.append(correction, submitCorrection);

      card.append(buttonRow, correctionForm);
    } else if (action.status === "failed" && action.result) {
      const result = document.createElement("p");
      result.className = "pending-action-result is-error";
      result.textContent = action.result;
      card.append(result);
    }
    container.append(card);
  }
}

async function refreshActions() {
  const requestedTaskId = currentTask()?.id || null;
  if (!requestedTaskId) {
    renderActions([]);
    return;
  }
  const response = await fetch("/api/actions", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load Google action approvals.");
  if ((currentTask()?.id || null) !== requestedTaskId) return;
  renderActions(result.actions.filter((action) => action.taskId === requestedTaskId));
}

async function refreshGoogleStatus() {
  const response = await fetch("/api/google/status", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not check Google connection.");
  elements["google-status"].textContent = result.connected
    ? `Connected: ${result.services.join(", ")}`
    : "Not connected";
  elements["connect-google"].hidden = result.connected;
  elements["disconnect-google"].hidden = !result.connected;
}

function updateInputAvailability() {
  const task = currentTask();
  const isBusy = Boolean(currentRun && livePollStatuses.has(currentRun.status));
  elements["run-answer"].disabled = !task || isBusy || isSending;
  elements["send-message"].disabled = !task || isBusy || isSending;
}

function renderRun(run) {
  currentRun = run;
  const task = currentTask();
  const dot = elements["agent-status-dot"];
  dot.className = "online-dot";
  elements["run-task-label"].textContent = task ? task.title : "Task agent";

  if (!run) {
    elements["run-header-meta"].textContent = "Work panel for this task · Gemini";
    elements["run-status-text"].textContent = task ? "Ready when you are." : "Choose a task to start.";
    elements["run-reply"].textContent = "";
    elements["check-now-run"].hidden = true;
    elements["cancel-run"].hidden = true;
    elements["run-controls"].hidden = true;
    elements["send-message"].textContent = "Run";
    elements["run-answer"].placeholder = "Optional details for the agent, or press Run…";
    dot.title = "Ready";
    renderRunLog([]);
    renderToolResults([]);
    updateInputAvailability();
    return;
  }

  elements["run-header-meta"].textContent =
    `${run.modelTurns}/${run.limits.maxModelTurns} turns · ${run.toolCalls}/${run.limits.maxToolCalls} tool calls`;

  const nextCheckNote = run.status === "waiting" && run.nextCheckAt
    ? ` · next check ~${formatClock(run.nextCheckAt)}`
    : "";
  const statusLabel = run.status.replaceAll("_", " ");
  elements["run-status-text"].textContent = `${statusLabel} — ${run.progress}${nextCheckNote}`;
  elements["run-reply"].textContent = run.error || run.reply || "";

  if (run.status === "queued" || run.status === "running") {
    dot.classList.add("is-working");
    dot.title = "Working";
  } else if (run.status === "waiting_approval" || run.status === "needs_input") {
    dot.classList.add("is-attention");
    dot.title = "Needs your attention";
  } else if (run.status === "waiting") {
    dot.classList.add("is-waiting");
    dot.title = "Waiting";
  } else if (run.status === "failed") {
    dot.classList.add("is-error");
    dot.title = "Failed";
  } else {
    dot.title = "Ready";
  }

  const canCheckNow = run.status === "waiting";
  const canCancel = activeRunStatuses.has(run.status);
  elements["check-now-run"].hidden = !canCheckNow;
  elements["cancel-run"].hidden = !canCancel;
  elements["run-controls"].hidden = !canCheckNow && !canCancel;

  if (run.status === "needs_input") {
    elements["send-message"].textContent = "Continue";
    elements["run-answer"].placeholder = "Answer the agent’s question…";
  } else if (run.status === "waiting") {
    elements["send-message"].textContent = "Update";
    elements["run-answer"].placeholder = "Send an update to resume early, or tap Check now…";
  } else if (run.status === "completed") {
    elements["send-message"].textContent = "Run";
    elements["run-answer"].placeholder = "Give a follow-up instruction, or tap Run to continue…";
  } else {
    elements["send-message"].textContent = "Run";
    elements["run-answer"].placeholder = "Optional details for the agent, or tap Run…";
  }

  renderRunLog(run.log || []);
  renderToolResults(run.toolResults || []);
  updateInputAvailability();
}

function scheduleNextPoll() {
  if (runPollTimer) {
    clearTimeout(runPollTimer);
    runPollTimer = null;
  }
  const openTaskIds = new Set(tasks.filter((task) => !task.done).map((task) => task.id));
  let hasFastRun = false;
  let hasWaitingRun = false;
  for (const [taskId, run] of runsByTask.entries()) {
    if (!openTaskIds.has(taskId)) continue;
    if (livePollStatuses.has(run.status)) hasFastRun = true;
    else if (run.status === "waiting") hasWaitingRun = true;
  }
  const hasScheduledTask = tasks.some((t) => !t.done && t.schedule && t.schedule.mode !== "none");
  const interval = hasFastRun ? 2000 : (hasWaitingRun || hasScheduledTask) ? 15_000 : 0;
  if (interval) {
    runPollTimer = setTimeout(() => refreshRuns().catch(reportError), interval);
  }
}

async function syncTasksFromServer() {
  await saveQueue.catch(() => {});
  const response = await fetch("/api/tasks", { cache: "no-store" });
  const data = await response.json();
  if (!response.ok) return;
  tasks = data.tasks;
  if (activeId && !tasks.some((t) => t.id === activeId && !t.done)) {
    activeId = null;
    populatedFocusTaskId = null;
  }
  render();
}

async function refreshRuns() {
  const requestedTaskId = currentTask()?.id || null;
  const response = await fetch("/api/runs", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load agent runs.");

  let newlyCompleted = false;
  const nextMap = new Map();
  for (const run of result.runs) {
    if (!nextMap.has(run.taskId)) nextMap.set(run.taskId, run);
    const previousStatus = lastKnownRunStatus.get(run.id);
    if (hasLoadedRunsOnce && previousStatus !== run.status) {
      if (notifyStatuses.has(run.status)) maybeNotifyRunChange(run);
      if (run.status === "completed") newlyCompleted = true;
    }
    lastKnownRunStatus.set(run.id, run.status);
  }
  hasLoadedRunsOnce = true;
  runsByTask = nextMap;

  if (newlyCompleted) await syncTasksFromServer();
  else render();

  if ((currentTask()?.id || null) === requestedTaskId) {
    const task = currentTask();
    renderRun(task ? runsByTask.get(task.id) || null : null);
    await refreshActions();
  }
  scheduleNextPoll();
}

elements["run-answer"].addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !isMobileViewport()) {
    event.preventDefault();
    elements["run-answer-form"].requestSubmit();
  }
});

elements["run-answer-form"].addEventListener("submit", async (event) => {
  event.preventDefault();
  const task = currentTask();
  if (!task || isSending) return;
  const message = elements["run-answer"].value.trim();
  const isResume = currentRun && (currentRun.status === "needs_input" || currentRun.status === "waiting");
  if (isResume && !message) {
    elements["run-answer"].focus();
    return;
  }
  clearError();
  isSending = true;
  updateInputAvailability();
  try {
    saveActiveNotesNow();
    await saveQueue;
    const response = await fetch(
      isResume ? `/api/runs/${encodeURIComponent(currentRun.id)}/resume` : "/api/runs",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          isResume
            ? { message }
            : { taskId: task.id, message, timeZone: localTimeZone() },
        ),
      },
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not start or resume the task agent.");
    elements["run-answer"].value = "";
    runsByTask.set(task.id, result.run);
    lastKnownRunStatus.set(result.run.id, result.run.status);
    render();
    renderRun(result.run);
    refreshRuns().catch(reportError);
  } catch (error) {
    reportError(error);
  } finally {
    isSending = false;
    updateInputAvailability();
  }
});

elements["check-now-run"].addEventListener("click", async () => {
  if (!currentRun || currentRun.status !== "waiting") return;
  clearError();
  elements["check-now-run"].disabled = true;
  try {
    const response = await fetch(`/api/runs/${encodeURIComponent(currentRun.id)}/check-now`, {
      method: "POST",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not wake the waiting run.");
    runsByTask.set(result.run.taskId, result.run);
    renderRun(result.run);
    refreshRuns().catch(reportError);
  } catch (error) {
    reportError(error);
  } finally {
    elements["check-now-run"].disabled = false;
  }
});

elements["cancel-run"].addEventListener("click", async () => {
  if (!currentRun) return;
  clearError();
  try {
    const response = await fetch(`/api/runs/${encodeURIComponent(currentRun.id)}/cancel`, {
      method: "POST",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not cancel the run.");
    runsByTask.set(result.run.taskId, result.run);
    render();
    renderRun(result.run);
    lastRenderedActionsKey = "";
    refreshActions().catch(reportError);
    scheduleNextPoll();
  } catch (error) {
    reportError(error);
  }
});

elements["pending-actions"].addEventListener("click", async (event) => {
  const correctionToggle = event.target.closest("[data-correct-toggle]");
  if (correctionToggle) {
    const form = elements["pending-actions"].querySelector(
      `[data-correction-for="${CSS.escape(correctionToggle.dataset.correctToggle)}"]`,
    );
    if (form) {
      form.hidden = !form.hidden;
      if (!form.hidden) form.querySelector("textarea").focus();
    }
    return;
  }
  const button = event.target.closest("[data-action-id]");
  if (!button) return;
  clearError();
  const card = button.closest(".pending-action");
  const decision = button.dataset.decision;
  const isApprove = decision === "approve" || decision === "approve-complete";

  let payload;
  if (isApprove && card) {
    try {
      payload = {
        arguments: collectEditedActionArguments(card),
        completeTask: decision === "approve-complete",
      };
    } catch (error) {
      reportError(new Error(`Invalid field value: ${error.message}`));
      return;
    }
  }

  const cardButtons = card ? [...card.querySelectorAll("button")] : [button];
  cardButtons.forEach((btn) => { btn.disabled = true; });

  try {
    const endpointDecision = isApprove ? "approve" : decision;
    const response = await fetch(
      `/api/actions/${encodeURIComponent(button.dataset.actionId)}/${endpointDecision}`,
      {
        method: "POST",
        ...(isApprove ? { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } : {}),
      },
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not process that action.");
    lastRenderedActionsKey = "";
    if (result.completedTask) {
      await syncTasksFromServer();
      resetTaskAgentView();
      renderRun(null);
      if (isMobileViewport()) setMobileTab("tasks");
    }
    await refreshRuns();
  } catch (error) {
    reportError(error);
    cardButtons.forEach((btn) => { btn.disabled = false; });
  }
});

elements["pending-actions"].addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-correction-for]");
  if (!form) return;
  event.preventDefault();
  const actionId = form.dataset.correctionFor;
  const message = form.querySelector("textarea").value.trim();
  if (!message) return;
  clearError();
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const response = await fetch(`/api/actions/${encodeURIComponent(actionId)}/correct`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message, timeZone: localTimeZone() }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not request a revised proposal.");
    lastRenderedActionsKey = "";
    await refreshRuns();
  } catch (error) {
    reportError(error);
    button.disabled = false;
  }
});

elements["disconnect-google"].addEventListener("click", async () => {
  try {
    const response = await fetch("/api/google/disconnect", { method: "POST" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not disconnect Google.");
    await refreshGoogleStatus();
  } catch (error) {
    reportError(error);
  }
});

elements["sign-out"].addEventListener("click", async () => {
  await fetch("/auth/logout", { method: "POST" });
  window.location.reload();
});

elements["today-label"].textContent = new Intl.DateTimeFormat(undefined, {
  weekday: "short", month: "short", day: "numeric",
}).format(new Date());

async function initialize() {
  const params = new URLSearchParams(window.location.search);
  const authError = params.get("error");
  if (authError) {
    const messages = {
      access_denied: "Google denied sign-in. Make sure your account is on the app’s Google Cloud test-user list.",
      oauth_state_expired: "The sign-in request expired or did not match this browser. Start sign-in again.",
      sign_in_again: "Your session changed while connecting Google. Sign in again, then reconnect Workspace.",
      oauth_failed: "Google sign-in could not finish. Check the Pi server log and the registered redirect URI.",
    };
    elements["auth-error"].textContent = messages[authError] || `Google sign-in failed: ${authError.replaceAll("_", " ")}.`;
    elements["auth-error"].hidden = false;
  }
  try {
    const sessionResponse = await fetch("/api/session", { cache: "no-store" });
    const session = await sessionResponse.json();
    if (!session.user) {
      elements["auth-gate"].hidden = false;
      return;
    }
    elements["app-shell"].hidden = false;
    elements["auth-gate"].hidden = true;
    elements["account-email"].textContent = session.user.email;
    elements["preferences-input"].value = session.preferences || "";
    updateNotificationControls();

    const [tasksResponse] = await Promise.all([
      fetch("/api/tasks", { cache: "no-store" }),
      refreshGoogleStatus(),
    ]);
    const taskData = await tasksResponse.json();
    if (!tasksResponse.ok) throw new Error(taskData.error || "Could not load your tasks.");
    tasks = taskData.tasks;
    let importedLegacyTasks = false;
    if (!tasks.length) {
      try {
        const legacy = JSON.parse(localStorage.getItem(legacyStorageKey) || "[]");
        if (Array.isArray(legacy)) {
          tasks = legacy.filter((task) =>
            task && typeof task.id === "string" && typeof task.title === "string" &&
            typeof task.done === "boolean" && Array.isArray(task.steps),
          ).map((task) => ({
            ...task,
            active: Boolean(task.active),
            steps: task.steps.filter((step) =>
              step && typeof step.id === "string" && typeof step.title === "string" &&
              typeof step.done === "boolean",
            ),
          }));
          importedLegacyTasks = tasks.length > 0;
        }
      } catch {
        tasks = [];
      }
    }
    const savedFocus = tasks.find((task) => task.active && !task.done);
    activeId = savedFocus?.id || null;
    const normalized = tasks.map((task) => ({ ...task, active: task.id === activeId }));
    if (JSON.stringify(normalized) !== JSON.stringify(taskData.tasks)) {
      tasks = normalized;
      await persistTasks();
    }
    if (importedLegacyTasks || taskData.tasks.length) localStorage.removeItem(legacyStorageKey);
    render();
    await refreshRuns();
  } catch (error) {
    elements["auth-gate"].hidden = false;
    elements["auth-error"].textContent = error.message || "Could not load your account.";
    elements["auth-error"].hidden = false;
  }
}

initialize();
