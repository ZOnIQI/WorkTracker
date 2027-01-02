function _safeStorageGet(type, key, fallback = null) {
  try { return window[type].getItem(key) ?? fallback; } catch (e) { return fallback; }
}
function _safeStorageSet(type, key, val) {
  try { window[type].setItem(key, val); } catch (e) {}
}

let activeState = null;
let expandedProjects = new Set(
  JSON.parse(_safeStorageGet('sessionStorage', 'expandedProjects') || '[]')
);
let initializedDefaultExpands = false;
let knownTasks = [];
let wakeLock = null;
let lastData = null;
let currentView = 'projects';

let weekOffset = 0;
let monthOffset = 0;
let showAllOlderReported = false;
let isNoteBoxOpen = false;

let isPomoDrawerOpen = false;

function togglePomoDrawer() {
  isPomoDrawerOpen = !isPomoDrawerOpen;
  const wrap = document.getElementById('pomoWrap');
  const btn = document.getElementById('pomoToggleBtn');
  if (wrap) wrap.style.display = isPomoDrawerOpen ? 'flex' : 'none';
  if (btn) btn.classList.toggle('open', isPomoDrawerOpen);
}

function getMostFrequentProjectRate(taskString) {
  if (!lastData || !Array.isArray(lastData.logs) || !taskString) return null;
  const { projName } = parseTaskString(taskString);
  const counts = {};
  const latestAt = {};
  lastData.logs.forEach(l => {
    const r = Number(l.rate) || 0;
    if (r <= 0) return;
    if (parseTaskString(l.taskName).projName.toLowerCase() !== projName.toLowerCase()) return;
    counts[r] = (counts[r] || 0) + 1;
    latestAt[r] = Math.max(latestAt[r] || 0, Number(l.endTime) || 0);
  });
  const entries = Object.entries(counts);
  if (entries.length === 0) return null;
  entries.sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return (latestAt[b[0]] || 0) - (latestAt[a[0]] || 0);
  });
  return parseFloat(entries[0][0]);
}

function prefillRateForTask(taskString) {
  if (activeState) return;
  const rateEl = document.getElementById('taskRateInput');
  const wrapEl = document.getElementById('rateInputWrap');
  if (!rateEl) return;
  wrapEl?.classList.remove('rate-error');
  const modeRate = getMostFrequentProjectRate(taskString);
  rateEl.value = modeRate !== null ? modeRate : '';
  resizeRateInput();
}

function triggerRateError() {
  const rateEl = document.getElementById('taskRateInput');
  const wrapEl = document.getElementById('rateInputWrap');
  if (!rateEl) return;
  if (wrapEl) {
    wrapEl.classList.remove('rate-error');
    void wrapEl.offsetWidth;
    wrapEl.classList.add('rate-error');
  }
  rateEl.focus();
  showUndoToast('Enter hourly rate ($/hr) for this new project first', null);
}

function applyLayoutPreferences(settings) {
  const s = settings || {};
  const side = s.timerSide || 'right';
  document.body.classList.toggle('timer-right', side === 'right');
  document.body.classList.toggle('force-mobile', Boolean(s.forceMobileLayout));
  document.body.classList.toggle('hide-stats-bar', s.showStatsBar === false);
  document.body.classList.toggle('hide-quick-tasks', s.showQuickTasks === false);
  document.body.classList.toggle('hide-pomodoro', s.showPomodoro === false);
  document.body.classList.toggle('hide-goal-bar', s.showGoalBar === false);
  document.body.classList.toggle('hide-timeline', s.showTimeline !== true);
  document.body.classList.toggle('hide-heatmap', s.showHeatmap === false);
  document.body.classList.toggle('hide-reporting', s.showReporting === false);
  document.body.classList.toggle('hide-earnings', s.showEarnings === false);
  document.body.classList.toggle('density-compact', s.uiDensity === 'compact');
  const repWord = (s.reportingLabel && String(s.reportingLabel).trim()) || 'Reported';
  const unrepWord = repWord.toLowerCase() === 'reported' ? 'Unreported' : `Un-${repWord.toLowerCase()}`;
  const unrepTitle = unrepWord.charAt(0).toUpperCase() + unrepWord.slice(1);
  const unrepLbl = document.getElementById('topUnrepLabel');
  if (unrepLbl) unrepLbl.textContent = unrepTitle;
  const optUnrep = document.getElementById('filterOptUnrep');
  if (optUnrep) optUnrep.textContent = unrepTitle;
  const optRep = document.getElementById('filterOptRep');
  if (optRep) optRep.textContent = repWord;
  const cpBtnLbl = document.getElementById('checkpointReportBtnLbl');
  if (cpBtnLbl) cpBtnLbl.textContent = `${repWord === 'Reported' ? 'Report' : `Mark ${repWord}`} So Far & Hold`;
  const settingsModalOpen = Boolean(document.getElementById('settingsModal')?.open);
  if (!settingsModalOpen) {
    if (s.themeBase && THEMES.includes(s.themeBase) && document.body.dataset.theme !== s.themeBase) {
      applyTheme(s.themeBase);
    }
    if (s.accentColor && /^#[0-9a-fA-F]{6}$/.test(s.accentColor)) {
      applyAccentHex(s.accentColor);
    }
    applyWallpaperPreferences(s);
  }
  renderWorkspaceSwitcher(s);
}

function resizeRateInput() {
  const rateEl = document.getElementById('taskRateInput');
  if (!rateEl) return;
  const txt = String(rateEl.value || rateEl.placeholder || '25');
  const chars = Math.max(2, Math.min(7, txt.length));
  rateEl.style.width = `${chars + 0.6}ch`;
}


let undoToastAction = null;
let undoToastTimeout = null;
let notesTimeout = null;
let taskRenameTimeout = null;
let activeSuggestionIndex = -1;
let sseSource = null;
let isServerConnected = true;

// Track per-task limit alerts so we only chime once at 5m-warning and once at limit
let lastWarnedLimitKey = '';
let isDeadlineDrawerOpen = false;
let pendingDeadlineAt = 0;
let pendingDeadlineOffsetMs = 0;
let lastWarnedDeadlineKey = '';
let lastReachedDeadlineKey = '';
const deadlineInitialSpanMs = {};
let lastReachedLimitKey = '';
let lastComputedTodayMs = 0;
let lastComputedUnrepMs = 0;

// --- READ-ONLY SCREENSHOT PRIVACY MODE ---
let isPrivacyMode = _safeStorageGet('localStorage', 'trackerPrivacyMode') === 'true';
let savedDraftTaskInput = '';

const EYE_OPEN_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
const EYE_OFF_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>`;

function maskText(str) {
  const raw = String(str ?? '');
  if (!isPrivacyMode || !raw) return raw;
  return raw
    .split(':')
    .map(part => '*'.repeat(Math.min(10, Math.max(4, part.trim().length))))
    .join(': ');
}

function updatePrivacyUI() {
  document.body.classList.toggle('privacy-mode', isPrivacyMode);

  const btn = document.getElementById('privacyToggleBtn');
  const miniBtn = document.getElementById('miniPrivacyBtn');
  const badge = document.getElementById('privacyBadge');
  const openManualBtn = document.getElementById('openManualBtn');
  const miniCaret = document.getElementById('miniTaskCaret');

  const icon = isPrivacyMode ? EYE_OFF_SVG : EYE_OPEN_SVG;
  const label = isPrivacyMode
    ? 'Privacy Mode ON — Read-Only for Screenshots (Click or Alt+H to unlock)'
    : 'Privacy Mode OFF (Click or Alt+H to mask all names & lock inputs)';

  if (badge) badge.style.display = isPrivacyMode ? 'inline-block' : 'none';
  if (openManualBtn) openManualBtn.disabled = isPrivacyMode;
  if (miniCaret) miniCaret.style.display = isPrivacyMode ? 'none' : 'inline';

  [btn, miniBtn].forEach(el => {
    if (!el) return;
    el.innerHTML = icon;
    el.title = label;
    el.classList.toggle('privacy-active', isPrivacyMode);
  });

  const taskInput = document.getElementById('taskInput');
  const notesInput = document.getElementById('activeNotes');
  const searchInput = document.getElementById('searchInput');

  if (taskInput) {
    taskInput.readOnly = isPrivacyMode;
    taskInput.placeholder = isPrivacyMode
      ? '********: **********'
      : 'Project: Specific Task (e.g. Acme: API Auth)';
  }
  if (notesInput) {
    notesInput.readOnly = isPrivacyMode;
    notesInput.placeholder = isPrivacyMode
      ? '************'
      : 'Session notes, ticket ID, or PR link...';
  }
  if (searchInput) {
    searchInput.readOnly = isPrivacyMode;
    searchInput.placeholder = isPrivacyMode
      ? 'Search locked in Privacy Mode'
      : 'Filter by project, task, or note...';
  }

  if (isPrivacyMode) {
    hideSuggestions();
    const switcher = document.getElementById('miniTaskSwitcher');
    if (switcher) switcher.style.display = 'none';
    // Close any open edit/rename/manual modals so screenshots never show modal text
    ['manualModal', 'editModal', 'renameModal', 'budgetModal', 'timesheetModal'].forEach(id => {
      const dlg = document.getElementById(id);
      if (dlg && dlg.open) dlg.close();
    });
  }
}

function togglePrivacyMode() {
  const taskInput = document.getElementById('taskInput');
  if (!isPrivacyMode && !activeState && taskInput) {
    savedDraftTaskInput = taskInput.value;
  }
  isPrivacyMode = !isPrivacyMode;
  _safeStorageSet('localStorage', 'trackerPrivacyMode', isPrivacyMode ? 'true' : 'false');
  updatePrivacyUI();
  applyLayoutPreferences(lastData?.settings);
  if (!isPrivacyMode && !activeState && taskInput) {
    taskInput.value = savedDraftTaskInput;
  }
  if (lastData) render(lastData, false);
}

const PROJECT_COLORS = [
  '#2f81f7',
  '#2ea043',
  '#d29922',
  '#a371f7',
  '#f778ba',
  '#39c5cf',
  '#f0883e'
];

function saveExpandedState() {
  try {
    _safeStorageSet('sessionStorage', 'expandedProjects', JSON.stringify(Array.from(expandedProjects)));
  } catch (e) {}
}

function setConnectionState(connected) {
  isServerConnected = Boolean(connected);
  const badge = document.getElementById('offlineBadge');
  const dot = document.getElementById('headerStatusDot');
  if (badge) badge.style.display = isServerConnected ? 'none' : 'inline-block';
  if (dot) {
    dot.classList.toggle('offline', !isServerConnected);
    if (!isServerConnected) {
      dot.title = 'Connection lost — Reconnecting...';
    }
  }
}

// --- SAFE AMOLED PIXEL-SHIFT PROTECTION ---
setInterval(() => {
  const stage = document.getElementById('miniCenterStage');
  if (!stage) return;
  if (
    document.body.dataset.theme !== 'amoled' &&
    !document.body.classList.contains('night-shift')
  ) {
    stage.style.transform = '';
    return;
  }
  const dx = (Math.random() * 6 - 3).toFixed(1);
  const dy = (Math.random() * 6 - 3).toFixed(1);
  stage.style.transform = `translate(${dx}px, ${dy}px)`;
}, 120000);

// --- POMODORO STATE (Server-Synced + Local Fallback) ---
let pomoState = _safeStorageGet('localStorage', 'pomoState') || 'idle';
let pomoEndTime = parseInt(_safeStorageGet('localStorage', 'pomoEndTime'), 10) || 0;
let lastNagTime = parseInt(_safeStorageGet('localStorage', 'lastNagTime'), 10) || 0;
let pomoCompletedToday = 0;

function savePomo(syncServer = true, incrementCompleted = false) {
  _safeStorageSet('localStorage', 'pomoState', pomoState);
  _safeStorageSet('localStorage', 'pomoEndTime', pomoEndTime.toString());
  _safeStorageSet('localStorage', 'lastNagTime', lastNagTime.toString());
  if (syncServer) {
    mutate('POST', '/api/pomo', {
      state: pomoState,
      endTime: pomoEndTime,
      lastNagTime,
      incrementCompleted
    }).catch(() => {});
  }
}

function playAlertChime(isWakeUp = false) {
  if (lastData?.settings?.pomoSound === false) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = isWakeUp ? [523.25, 659.25, 783.99, 1046.5] : [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      const startAt = ctx.currentTime + idx * 0.14;
      osc.frequency.setValueAtTime(freq, startAt);
      gain.gain.setValueAtTime(0.14, startAt);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(startAt + 0.35);
    });
  } catch (e) {}
}

function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
}

function notifyUser(title, body, isWakeUp = false) {
  playAlertChime(isWakeUp);
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, { body, icon: '/icon.svg' });
    } catch (e) {}
  }
}

// --- MINI MODE, FULLSCREEN, NIGHT SHIFT & IN-PLACE TASK SWITCHER ---
function updateStandbyClock() {
  const now = new Date();
  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  const s = String(now.getSeconds()).padStart(2, '0');
  const clockEl = document.getElementById('standbyClock');
  if (clockEl) clockEl.textContent = `${h}:${m}:${s}`;
}
setInterval(updateStandbyClock, 1000);
updateStandbyClock();

function applyNightShift(enabled) {
  document.body.classList.toggle('night-shift', Boolean(enabled));
}
applyNightShift(_safeStorageGet('localStorage', 'miniNightShift') === 'true');

function toggleNightShift() {
  const next = !document.body.classList.contains('night-shift');
  _safeStorageSet('localStorage', 'miniNightShift', next ? 'true' : 'false');
  applyNightShift(next);
}

function toggleMiniMode() {
  const isMini = document.body.classList.toggle('mini-mode');
  const miniHeader = document.getElementById('miniModeHeader');
  if (miniHeader) miniHeader.style.display = isMini ? 'flex' : 'none';

  const switcher = document.getElementById('miniTaskSwitcher');
  if (switcher && !isMini) switcher.style.display = 'none';

  if (isMini) {
    acquireWakeLock();
    if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  } else {
    if (document.exitFullscreen && document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }
}

function toggleMiniTaskSwitcher() {
  if (isPrivacyMode) return;
  const switcher = document.getElementById('miniTaskSwitcher');
  if (!switcher) return;
  const isOpen = switcher.style.display === 'flex';
  if (isOpen) {
    switcher.style.display = 'none';
    return;
  }
  const input = document.getElementById('miniSwitchInput');
  if (input) {
    input.value = activeState ? activeState.taskName : '';
  }
  switcher.style.display = 'flex';
  if (input) {
    input.focus();
    input.select();
  }
}

async function submitMiniSwitchInput() {
  if (isPrivacyMode) return;
  const input = document.getElementById('miniSwitchInput');
  const val = (input?.value || '').trim();
  const switcher = document.getElementById('miniTaskSwitcher');
  if (switcher) switcher.style.display = 'none';
  if (!val) return;
  await startSpecificTask(val);
}

document.getElementById('miniSwitchInput')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitMiniSwitchInput();
  }
});

// --- KEYBOARD SHORTCUTS ---
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    hideSuggestions();
    const switcher = document.getElementById('miniTaskSwitcher');
    if (switcher) switcher.style.display = 'none';
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
  }

  // Alt + H toggles Screenshot Privacy Mode instantly
  if (e.altKey && e.key.toLowerCase() === 'h') {
    e.preventDefault();
    togglePrivacyMode();
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    if (activeState) {
      stopTimer();
    } else if (!isPrivacyMode && document.getElementById('taskInput').value.trim() !== '') {
      startTimer();
    }
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
    if (activeState) {
      e.preventDefault();
      togglePause();
    }
  }
});

// --- THEME ---
const THEMES = ['midnight', 'dim', 'slate', 'amoled', 'light'];
const THEME_NAMES = {
  midnight: 'Midnight Glass',
  dim: 'Dark Classic',
  slate: 'Midnight Slate',
  amoled: 'OLED Black',
  light: 'Light'
};
const THEME_ICONS = {
  midnight: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z"></path></svg>',
  dim: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>',
  amoled: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8"></circle></svg>',
  slate: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="4"></rect><line x1="3" y1="12" x2="21" y2="12"></line></svg>',
  light: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>'
};

function applyTheme(theme) {
  if (!THEMES.includes(theme)) theme = 'midnight';
  document.body.dataset.theme = theme;
  const toggleEl = document.getElementById('themeToggle');
  if (toggleEl) {
    toggleEl.innerHTML = THEME_ICONS[theme];
    toggleEl.title = `Theme: ${THEME_NAMES[theme] || theme} (Tap to switch)`;
  }
  const metaTheme = document.getElementById('themeColorMeta');
  if (metaTheme) {
    if (theme === 'amoled') metaTheme.setAttribute('content', '#000000');
    else if (theme === 'light') metaTheme.setAttribute('content', '#f4f6f9');
    else if (theme === 'midnight') metaTheme.setAttribute('content', '#0c0f17');
    else metaTheme.setAttribute('content', '#090d13');
  }
}

async function toggleTheme() {
  const current = document.body.dataset.theme || 'midnight';
  const nextIdx = (THEMES.indexOf(current) + 1) % THEMES.length;
  const next = THEMES[nextIdx];
  _safeStorageSet('localStorage', 'trackerTheme', next);
  applyTheme(next);
  if (lastData?.settings) lastData.settings.themeBase = next;
  try {
    const data = await mutate('POST', '/api/settings', { themeBase: next });
    if (data) applyServerState(data, true);
  } catch (e) {}
}
applyTheme(_safeStorageGet('localStorage', 'trackerTheme') || 'midnight');
updatePrivacyUI();

if ('serviceWorker' in navigator) {
  let refreshingSw = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshingSw) return;
    refreshingSw = true;
    window.location.reload();
  });
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(reg => {
    reg.update().catch(() => {});
  }).catch(() => {});
}

// --- WAKE LOCK & REAL-TIME SSE SYNC ---
async function acquireWakeLock() {
  if (!('wakeLock' in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch (err) {}
}

async function releaseWakeLock() {
  if (wakeLock) {
    try {
      await wakeLock.release();
    } catch (err) {}
    wakeLock = null;
  }
}

function connectSSE() {
  if (!('EventSource' in window)) return;
  if (sseSource) {
    try {
      sseSource.close();
    } catch (e) {}
  }
  try { sseSource = new EventSource('/api/events'); } catch (e) { return; }
  sseSource.onopen = () => {
    setConnectionState(true);
  };
  sseSource.onmessage = event => {
    setConnectionState(true);
    try {
      const data = JSON.parse(event.data);
      applyServerState(data, Boolean(data._metaOnly));
    } catch (e) {}
  };
  sseSource.onerror = () => {
    setConnectionState(false);
    try {
      sseSource.close();
    } catch (e) {}
    setTimeout(connectSSE, 4000);
  };
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    
['setTimerSide', 'setForceMobile', 'setShowStatsBar', 'setShowQuickTasks', 'setShowPomodoro', 'setShowGoalBar', 'setShowTimeline', 'setShowHeatmap'].forEach(id => {
  document.getElementById(id)?.addEventListener('change', () => {
    applyLayoutPreferences({
      timerSide: document.getElementById('setTimerSide')?.value || 'right',
      forceMobileLayout: Boolean(document.getElementById('setForceMobile')?.checked),
      showStatsBar: Boolean(document.getElementById('setShowStatsBar')?.checked),
      showQuickTasks: Boolean(document.getElementById('setShowQuickTasks')?.checked),
      showPomodoro: Boolean(document.getElementById('setShowPomodoro')?.checked),
      showGoalBar: Boolean(document.getElementById('setShowGoalBar')?.checked),
      showTimeline: Boolean(document.getElementById('setShowTimeline')?.checked),
      showHeatmap: Boolean(document.getElementById('setShowHeatmap')?.checked)
    });
  });
});

document.getElementById('manName')?.addEventListener('input', e => {
  const manRateEl = document.getElementById('manRate');
  if (!manRateEl) return;
  const r = getMostFrequentProjectRate(e.target.value);
  if (r !== null) manRateEl.value = r;
});

fetchState();
    if (activeState && !activeState.isPaused) acquireWakeLock();
  } else if (activeState && !isPrivacyMode) {
    saveActiveNotes();
  }
});

window.addEventListener('focus', () => {
  fetchState();
});

// --- FORMATTERS & CROSS-MIDNIGHT OVERLAP HELPERS ---
function formatHMS(ms) {
  const safeMs = Math.max(0, ms);
  const totalSec = Math.floor(safeMs / 1000);
  const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
  const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function getExactMins(ms) {
  const mins = Math.floor(Math.max(0, ms) / 60000);
  return mins === 0 && ms > 0 ? 1 : mins;
}

function formatHistoryTime(ms) {
  const totalMins = Math.floor(Math.max(0, ms) / 60000);
  const h = String(Math.floor(totalMins / 60)).padStart(2, '0');
  const m = String(totalMins % 60).padStart(2, '0');
  if (totalMins === 0 && ms > 0) return '<1m (1m)';
  return `${h}:${m} (${totalMins}m)`;
}

function formatTextDuration(ms) {
  const totalMin = Math.floor(Math.max(0, ms) / 60000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return `${hours}h ${mins}m`;
}

function toDateInputValue(ms) {
  const d = new Date(ms || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toTimeInputValue(ms) {
  const d = new Date(ms || Date.now());
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

function updateDocumentTitle(active) {
  const displayTask = active ? maskText(active.taskName) : '';
  if (active && !active.isPaused) {
    const el = getElapsedMs(active, Date.now());
    const earned = (lastData?.settings?.goalMode === 'money' && active.rate > 0)
      ? ` · $${((el / 3600000) * active.rate).toFixed(2)}`
      : '';
    document.title = `(${formatHMS(el)}${earned}) ${displayTask} · Work Tracker`;
  } else if (active && active.isPaused) {
    document.title = `[Paused] ${displayTask} · Work Tracker`;
  } else {
    document.title = 'Work Tracker';
  }
}

function isSameDay(a, b) {
  return (
    a.getDate() === b.getDate() &&
    a.getMonth() === b.getMonth() &&
    a.getFullYear() === b.getFullYear()
  );
}

function getOverlapMsForDay(startTime, endTime, duration, targetDayDate) {
  if (!duration || duration <= 0) return 0;
  const dayStart = new Date(
    targetDayDate.getFullYear(),
    targetDayDate.getMonth(),
    targetDayDate.getDate(),
    0,
    0,
    0,
    0
  ).getTime();
  const dayEnd = dayStart + 86400000;

  const s = Number(startTime) || 0;
  const e = Number(endTime) || s + duration;

  if (s >= dayStart && e <= dayEnd) {
    return duration;
  }
  if (e <= dayStart || s >= dayEnd) {
    return 0;
  }

  const overlapSpan = Math.max(0, Math.min(e, dayEnd) - Math.max(s, dayStart));
  const totalSpan = Math.max(1, e - s);
  const ratio = Math.min(1, duration / totalSpan);
  return Math.round(overlapSpan * ratio);
}

function isToday(dateMs) {
  if (!dateMs) return false;
  return isSameDay(new Date(dateMs), new Date());
}

function getBaseTaskName(name) {
  if (!name) return 'Task';
  const str = String(name).trim();
  const lastSpace = str.lastIndexOf(' ');
  if (lastSpace !== -1) {
    const lastPart = str.slice(lastSpace + 1).replace(/[\(\)#\-]/g, '');
    if (/^\d+$/.test(lastPart)) {
      let base = str.slice(0, lastSpace).trim();
      while (
        base.endsWith('-') ||
        base.endsWith('#') ||
        base.endsWith(':') ||
        base.endsWith('_')
      ) {
        base = base.slice(0, -1).trim();
      }
      if (base.length > 0) return base;
    }
  }
  return str;
}

function parseTaskString(fullString) {
  const taskStr = String(fullString || '').trim() || 'Task';
  let projName = taskStr;
  let specificTask = '';
  if (taskStr.includes(':')) {
    projName = taskStr.split(':')[0].trim() || 'Task';
    specificTask = taskStr.substring(taskStr.indexOf(':') + 1).trim();
  } else {
    projName = getBaseTaskName(taskStr);
    specificTask = taskStr;
  }
  return { projName, specificTask, fullTaskName: taskStr };
}

function getElapsedMs(active, now) {
  if (!active) return 0;
  const pausedTotal =
    (active.pausedMs || 0) + (active.isPaused ? Math.max(0, now - active.pauseStart) : 0);
  const liveSegment = Math.max(0, now - active.startTime - pausedTotal);
  return Math.max(0, liveSegment + (active.priorDuration || 0));
}

function escapeHtml(text) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(text ?? '').replace(/[&<>"']/g, ch => map[ch]);
}

// --- OPTIONAL PER-TASK TIME LIMIT CHECK ---
function checkTaskLimitBanner(active, liveElapsedMs) {
  const banner = document.getElementById('taskLimitBanner');
  const bannerText = document.getElementById('taskLimitBannerText');
  if (!banner || !bannerText) return;

  const limitMins = Number(active?.limitMins) || 0;
  if (!active || limitMins <= 0) {
    banner.style.display = 'none';
    banner.classList.remove('limit-reached');
    return;
  }

  let priorTaskMs = 0;
  const activeChainId = Number(active.chainId) || 0;
  if (activeChainId > 0) {
    (lastData?.logs || []).forEach(l => {
      if (Number(l.chainId) === activeChainId) priorTaskMs += l.duration || 0;
    });
    (lastData?.parked || []).forEach(p => {
      if (Number(p.chainId) === activeChainId && p.id !== active.id) priorTaskMs += p.elapsedMs || 0;
    });
  }
  const totalTaskElapsedMs = priorTaskMs + liveElapsedMs;
  const limitMs = limitMins * 60000;
  const warnMs = Math.max(0, (limitMins - 10) * 60000);
  const key = `${active.id}_${limitMins}`;
  const limitLabel = limitMins >= 60 && limitMins % 60 === 0 ? `${limitMins / 60}h` : `${limitMins}m`;
  const multiSuffix = priorTaskMs > 0 ? ' (total across days)' : '';

  if (totalTaskElapsedMs >= limitMs) {
    banner.style.display = 'flex';
    banner.classList.add('limit-reached');
    bannerText.textContent = `🚨 Task time cap (${limitLabel}) reached${multiSuffix}!`;
    if (lastReachedLimitKey !== key) {
      lastReachedLimitKey = key;
      notifyUser('Task Time Limit Reached!', `You have reached the ${limitLabel} cap for this task.`, true);
    }
  } else if (limitMins > 5 && totalTaskElapsedMs >= warnMs) {
    const minsLeft = Math.max(1, Math.ceil((limitMs - totalTaskElapsedMs) / 60000));
    banner.style.display = 'flex';
    banner.classList.remove('limit-reached');
    bannerText.textContent = `⚠️ ${minsLeft}m left before ${limitLabel} task cap${multiSuffix}`;
    if (lastWarnedLimitKey !== key) {
      lastWarnedLimitKey = key;
      playAlertChime(false);
    }
  } else {
    banner.style.display = 'none';
    banner.classList.remove('limit-reached');
  }
}


// --- OPTIONAL TASK DEADLINE (WALL-CLOCK CUTOFF) ---
function formatDeadlineClock(ts) {
  const d = new Date(ts);
  const now = new Date();
  const timeStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return timeStr;
  const tom = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const isTomorrow = d.getFullYear() === tom.getFullYear() && d.getMonth() === tom.getMonth() && d.getDate() === tom.getDate();
  if (isTomorrow) return `Tomorrow ${timeStr}`;
  const dateStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${dateStr} ${timeStr}`;
}

function formatDeadlineSpan(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = n => String(n).padStart(2, '0');
  if (days > 0) return `${days}d ${h}h ${pad(m)}m`;
  return h > 0 ? `${h}h ${pad(m)}m ${pad(s)}s` : `${pad(m)}:${pad(s)}`;
}

function toLocalDateTimeInputValue(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${mo}-${da}T${hh}:${mm}`;
}

function toggleDeadlineDrawer() {
  isDeadlineDrawerOpen = !isDeadlineDrawerOpen;
  const drawer = document.getElementById('deadlineDrawer');
  const btn = document.getElementById('deadlineToggleBtn');
  if (drawer) drawer.style.display = isDeadlineDrawerOpen ? 'flex' : 'none';
  if (btn) btn.classList.toggle('open', isDeadlineDrawerOpen);

  if (isDeadlineDrawerOpen) {
    const dtEl = document.getElementById('deadlineDateTimeInput');
    if (dtEl) {
      const existingTs = Number(activeState?.deadlineAt) || pendingDeadlineAt || 0;
      const baseTs = existingTs > Date.now() ? existingTs : (Date.now() + 24 * 3600 * 1000);
      dtEl.value = toLocalDateTimeInputValue(baseTs);
    }
  }
}

async function applyTaskDeadline(deadlineAtTs, offsetMs = 0) {
  const now = Date.now();
  if (activeState) {
    const finalTs = deadlineAtTs > 0 ? Math.floor(deadlineAtTs) : (offsetMs > 0 ? Math.floor(now + offsetMs) : 0);
    if (finalTs <= now) return;
    const key = `${activeState.id}_${finalTs}`;
    deadlineInitialSpanMs[key] = finalTs - now;
    isDeadlineDrawerOpen = false;
    const drawer = document.getElementById('deadlineDrawer');
    if (drawer) drawer.style.display = 'none';
    const data = await mutate('POST', '/api/active-notes', { deadlineAt: finalTs });
    if (data) {
      activeState = data.active;
      lastData = data;
      checkTaskDeadlineBanner(activeState);
    }
  } else {
    if (offsetMs > 0) {
      pendingDeadlineOffsetMs = Math.floor(offsetMs);
      pendingDeadlineAt = 0;
    } else if (deadlineAtTs > now) {
      pendingDeadlineAt = Math.floor(deadlineAtTs);
      pendingDeadlineOffsetMs = 0;
    } else {
      return;
    }
    isDeadlineDrawerOpen = false;
    const drawer = document.getElementById('deadlineDrawer');
    if (drawer) drawer.style.display = 'none';
    checkTaskDeadlineBanner(null);
  }
}

function setDeadlineRelative(totalMins) {
  const mins = Number(totalMins) || 0;
  if (mins <= 0) return;
  applyTaskDeadline(0, mins * 60000);
}

function setDeadlineFromCustomInputs() {
  const d = Math.max(0, parseInt(document.getElementById('deadlineCustomDays')?.value, 10) || 0);
  const h = Math.max(0, parseInt(document.getElementById('deadlineCustomHours')?.value, 10) || 0);
  const m = Math.max(0, parseInt(document.getElementById('deadlineCustomMins')?.value, 10) || 0);
  const totalMins = d * 1440 + h * 60 + m;
  if (totalMins <= 0) return;
  applyTaskDeadline(0, totalMins * 60000);
}

function setDeadlineExactDateTime() {
  const val = document.getElementById('deadlineDateTimeInput')?.value;
  if (!val) return;
  const targetTs = new Date(val).getTime();
  if (isNaN(targetTs) || targetTs <= Date.now()) {
    showUndoToast('Choose a future date and time for the deadline', null);
    return;
  }
  applyTaskDeadline(targetTs, 0);
}

async function clearTaskDeadline(ev) {
  if (ev) ev.stopPropagation();
  pendingDeadlineAt = 0;
  pendingDeadlineOffsetMs = 0;
  isDeadlineDrawerOpen = false;
  const drawer = document.getElementById('deadlineDrawer');
  if (drawer) drawer.style.display = 'none';
  if (activeState) {
    const data = await mutate('POST', '/api/active-notes', { deadlineAt: 0 });
    if (data) {
      activeState = data.active;
      lastData = data;
    }
  }
  checkTaskDeadlineBanner(activeState);
}

function checkTaskDeadlineBanner(active) {
  const btn = document.getElementById('deadlineToggleBtn');
  const banner = document.getElementById('taskDeadlineBanner');
  const textEl = document.getElementById('taskDeadlineBannerText');
  if (!btn || !banner || !textEl) return;

  const now = Date.now();
  const activeDeadline = Number(active?.deadlineAt) || 0;

  if (active && activeDeadline > 0) {
    btn.style.display = 'none';
    banner.style.display = 'flex';
    banner.classList.remove('deadline-staged', 'deadline-warning', 'deadline-overdue');

    const remainingMs = activeDeadline - now;
    const dueLabel = formatDeadlineClock(activeDeadline);
    const key = `${active.id}_${activeDeadline}`;
    const warnThresholdMs = 15 * 60000;

    if (remainingMs <= 0) {
      const overdueMs = Math.abs(remainingMs);
      banner.classList.add('deadline-overdue');
      textEl.textContent = `🚨 Deadline passed · +${formatDeadlineSpan(overdueMs)} (Due ${dueLabel})`;
      if (lastReachedDeadlineKey !== key) {
        lastReachedDeadlineKey = key;
        notifyUser('Task Deadline Reached!', `Deadline (${dueLabel}) reached for "${maskText(active.taskName)}".`, true);
      }
    } else if (remainingMs <= warnThresholdMs) {
      banner.classList.add('deadline-warning');
      textEl.textContent = `⚠️ Due ${dueLabel} · ${formatDeadlineSpan(remainingMs)} left`;
      const initialSpan = deadlineInitialSpanMs[key];
      const shouldChime = initialSpan === undefined || initialSpan > warnThresholdMs;
      if (shouldChime && lastWarnedDeadlineKey !== key) {
        lastWarnedDeadlineKey = key;
        playAlertChime(false);
        notifyUser('Deadline Approaching', `${Math.max(1, Math.ceil(remainingMs / 60000))}m left until ${dueLabel}.`, false);
      }
    } else {
      textEl.textContent = `⏳ Due ${dueLabel} · ${formatDeadlineSpan(remainingMs)} left`;
    }
    return;
  }

  // Idle state: show staged deadline if user picked one before pressing Start
  if (!active && (pendingDeadlineOffsetMs > 0 || pendingDeadlineAt > now)) {
    btn.style.display = 'none';
    banner.style.display = 'flex';
    banner.classList.remove('deadline-warning', 'deadline-overdue');
    banner.classList.add('deadline-staged');
    if (pendingDeadlineOffsetMs > 0) {
      const totalMins = Math.round(pendingDeadlineOffsetMs / 60000);
      const d = Math.floor(totalMins / 1440);
      const h = Math.floor((totalMins % 1440) / 60);
      const m = totalMins % 60;
      const spanLabel = d > 0 ? (h > 0 ? `${d}d ${h}h` : `${d}d`) : (h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`);
      const estClock = formatDeadlineClock(now + pendingDeadlineOffsetMs);
      textEl.textContent = `⏰ Deadline on start: +${spanLabel} (~${estClock})`;
    } else {
      const dueLabel = formatDeadlineClock(pendingDeadlineAt);
      textEl.textContent = `⏰ Deadline on start: ${dueLabel} (${formatDeadlineSpan(pendingDeadlineAt - now)})`;
    }
    return;
  }

  // Clear stale past pending clock deadline if time passed while idle
  if (!active && pendingDeadlineAt > 0 && pendingDeadlineAt <= now) {
    pendingDeadlineAt = 0;
  }

  banner.style.display = 'none';
  banner.classList.remove('deadline-staged', 'deadline-warning', 'deadline-overdue');
  btn.style.display = 'inline-flex';
  btn.classList.toggle('open', isDeadlineDrawerOpen);
}


function getParkedDeadlineInfo(deadlineAt, now) {
  const ts = Number(deadlineAt) || 0;
  if (ts <= 0) return null;
  const rem = ts - now;
  const dueLabel = formatDeadlineClock(ts);
  if (rem <= 0) {
    return {
      state: 'overdue',
      text: `🚨 Overdue +${formatDeadlineSpan(Math.abs(rem))} (Due ${dueLabel})`,
      dueLabel,
      rem
    };
  }
  if (rem <= 15 * 60000) {
    return {
      state: 'warning',
      text: `⚠️ Due ${dueLabel} · ${formatDeadlineSpan(rem)} left`,
      dueLabel,
      rem
    };
  }
  return {
    state: 'normal',
    text: `⏳ Due ${dueLabel} · ${formatDeadlineSpan(rem)} left`,
    dueLabel,
    rem
  };
}

function renderParkedTasks(parkedList, hasActive) {
  const container = document.getElementById('parkedTasksContainer');
  if (!container) return;
  const list = Array.isArray(parkedList) ? parkedList : [];
  if (list.length === 0) {
    container.style.display = 'none';
    container.innerHTML = '';
    container.dataset.sig = '';
    return;
  }

  container.style.display = 'flex';
  const now = Date.now();
  const repWord = (lastData?.settings?.reportingLabel && String(lastData.settings.reportingLabel).trim()) || 'Reported';
  const sig = `${Boolean(hasActive)}|${isPrivacyMode}|${repWord}|${(lastData?.logs || []).length}|` + list.map(p => `${p.id}:${p.chainId || 0}:${p.taskName}:${p.elapsedMs}:${p.deadlineAt}:${getTaskPriorReportedMs(p)}`).join('||');
  if (container.dataset.sig !== sig) {
    container.dataset.sig = sig;
    const resumeLabel = hasActive ? '⇄ Swap' : '▶ Resume';
    const resumeTitle = hasActive
      ? 'Put current task on hold and switch back to this task'
      : 'Resume this task';
    const rowsHtml = list
      .map(p => {
        const dl = getParkedDeadlineInfo(p.deadlineAt, now);
        const stateCls = dl ? (dl.state === 'overdue' ? ' parked-overdue' : (dl.state === 'warning' ? ' parked-warning' : '')) : '';
        const dlCls = dl ? (dl.state === 'overdue' ? ' is-overdue' : (dl.state === 'warning' ? ' is-warning' : '')) : '';
        const dlHtml = dl
          ? `<div class="parked-deadline-line${dlCls}" data-parked-dl="${p.id}">${escapeHtml(dl.text)}</div>`
          : '';
        const priorRepMs = getTaskPriorReportedMs(p);
        const priorHtml = priorRepMs > 0
          ? `<div class="parked-prior-sub">✓ ${escapeHtml(repWord)} so far: ${formatTextDuration(priorRepMs)}</div>`
          : '';
        const hasNewElapsed = (p.elapsedMs || 0) >= 1000;
        const elapsedLabel = hasNewElapsed ? formatHMS(p.elapsedMs) : '00:00 (Next day)';
        return `
          <div class="parked-item${stateCls}" data-parked-card="${p.id}">
            <div class="parked-info">
              <div class="parked-title-row">
                <span class="parked-name" title="${escapeHtml(maskText(p.taskName))}">${escapeHtml(maskText(p.taskName))}</span>
                <span class="parked-elapsed">${elapsedLabel}</span>
              </div>
              ${priorHtml}
              ${dlHtml}
            </div>
            <div class="parked-actions">
              <button type="button" class="parked-btn resume-btn" onclick="unparkTask(${p.id})" title="${resumeTitle}">${resumeLabel}</button>
              ${hasNewElapsed ? `<button type="button" class="parked-btn complete-btn parked-checkpoint-btn" onclick="checkpointReportParked(${p.id})" title="Mark ${escapeHtml(repWord)} so far (copies minutes) &amp; keep task On Hold for next day">✅</button>` : ''}
              ${hasNewElapsed ? `<button type="button" class="parked-btn complete-btn" onclick="completeParkedTask(${p.id})" title="Finish &amp; move to un-billed logs">✓</button>` : ''}
              <button type="button" class="parked-btn discard-btn" onclick="discardParkedTask(${p.id})" title="${hasNewElapsed ? 'Discard on-hold task' : 'Close multi-day hold (reported logs stay saved)'}">×</button>
            </div>
          </div>
        `;
      })
      .join('');
    container.innerHTML = `
      <div class="parked-header">
        <span>📌 On Hold (${list.length})</span>
        <span>${hasActive ? 'Swap anytime' : 'Ready to resume'}</span>
      </div>
      ${rowsHtml}
    `;
  } else {
    updateParkedDeadlinesLive();
  }
}


function updateTopOnHoldPill(active, parkedList) {
  const pill = document.getElementById('topOnHoldPill');
  const strEl = document.getElementById('topOnHoldStr');
  if (!pill || !strEl) return;

  const list = Array.isArray(parkedList) ? parkedList : [];
  const isPausedActive = Boolean(active && active.isPaused);
  const holdCount = list.length + (isPausedActive ? 1 : 0);

  if (holdCount === 0) {
    pill.style.display = 'none';
    pill.classList.remove('is-warning', 'is-overdue');
    return;
  }

  const now = Date.now();
  let holdMs = list.reduce((sum, p) => sum + (Number(p.elapsedMs) || 0), 0);
  if (isPausedActive) holdMs += getElapsedMs(active, now);

  // Check nearest deadline across on-hold + paused tasks
  const deadlines = [];
  list.forEach(p => {
    if (Number(p.deadlineAt) > 0) deadlines.push({ ts: Number(p.deadlineAt), name: p.taskName });
  });
  if (isPausedActive && Number(active.deadlineAt) > 0) {
    deadlines.push({ ts: Number(active.deadlineAt), name: active.taskName });
  }
  deadlines.sort((a, b) => a.ts - b.ts);

  pill.style.display = 'inline-flex';
  pill.classList.remove('is-warning', 'is-overdue');

  if (deadlines.length > 0) {
    const nearest = deadlines[0];
    const rem = nearest.ts - now;
    if (rem <= 0) {
      pill.classList.add('is-overdue');
      strEl.textContent = `🚨 ${holdCount} · Overdue`;
    } else if (rem <= 15 * 60000) {
      pill.classList.add('is-warning');
      strEl.textContent = `⚠️ ${holdCount} · ${Math.max(1, Math.ceil(rem / 60000))}m left`;
    } else {
      strEl.textContent = `📌 ${holdCount} · ${formatTextDuration(holdMs)}`;
    }
  } else {
    strEl.textContent = `📌 ${holdCount} · ${formatTextDuration(holdMs)}`;
  }

  const namesSummary = [
    ...(isPausedActive ? [`${maskText(active.taskName)} (Paused)`] : []),
    ...list.map(p => maskText(p.taskName))
  ].join(' • ');
  pill.title = `On Hold (${holdCount}): ${namesSummary} — tap to jump`;
}

function focusOnHoldTasks() {
  const parkedEl = document.getElementById('parkedTasksContainer');
  const mainEl = document.getElementById('mainCard');
  const target = (parkedEl && parkedEl.style.display !== 'none') ? parkedEl : mainEl;
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('hold-focus-pulse');
  void target.offsetWidth;
  target.classList.add('hold-focus-pulse');
  setTimeout(() => target.classList.remove('hold-focus-pulse'), 1800);
}

function updateParkedDeadlinesLive() {
  updateTopOnHoldPill(activeState, lastData?.parked);
  const now = Date.now();
  // Check alerts across all workspaces in rawServerData so no deadline is missed
  const allParked = Array.isArray(rawServerData?.parked) ? rawServerData.parked : (lastData?.parked || []);
  allParked.forEach(p => {
    const dlTs = Number(p.deadlineAt) || 0;
    if (dlTs <= 0) return;
    const rem = dlTs - now;
    const dueLabel = formatDeadlineClock(dlTs);
    const key = `${p.id}_${dlTs}`;
    const warnThresholdMs = 15 * 60000;
    if (rem <= 0) {
      if (lastReachedDeadlineKey !== key) {
        lastReachedDeadlineKey = key;
        notifyUser('On-Hold Task Deadline Reached!', `Deadline (${dueLabel}) reached for "${maskText(p.taskName)}" (On Hold).`, true);
      }
    } else if (rem <= warnThresholdMs) {
      const initialSpan = deadlineInitialSpanMs[key];
      const shouldChime = initialSpan === undefined || initialSpan > warnThresholdMs;
      if (shouldChime && lastWarnedDeadlineKey !== key) {
        lastWarnedDeadlineKey = key;
        playAlertChime(false);
        notifyUser('On-Hold Deadline Approaching', `${Math.max(1, Math.ceil(rem / 60000))}m left for "${maskText(p.taskName)}" (Due ${dueLabel}).`, false);
      }
    }
  });

  // Update visible DOM labels in place without rebuilding buttons
  const visibleParked = lastData?.parked || [];
  visibleParked.forEach(p => {
    const dlEl = document.querySelector(`[data-parked-dl="${p.id}"]`);
    const cardEl = document.querySelector(`[data-parked-card="${p.id}"]`);
    if (!dlEl || !cardEl) return;
    const dl = getParkedDeadlineInfo(p.deadlineAt, now);
    if (!dl) return;
    dlEl.textContent = dl.text;
    dlEl.classList.toggle('is-warning', dl.state === 'warning');
    dlEl.classList.toggle('is-overdue', dl.state === 'overdue');
    cardEl.classList.toggle('parked-warning', dl.state === 'warning');
    cardEl.classList.toggle('parked-overdue', dl.state === 'overdue');
  });
}

async function parkCurrentTask() {
  if (!activeState) return;
  const notes = isPrivacyMode
    ? activeState.notes
    : (document.getElementById('activeNotes')?.value ?? activeState.notes);
  const taskName = isPrivacyMode
    ? activeState.taskName
    : (document.getElementById('taskInput')?.value.trim() || activeState.taskName);
  const heldName = maskText(taskName);
  const data = await mutate('POST', '/api/park', { timestamp: Date.now(), notes, taskName });
  if (pomoState === 'work' || pomoState === 'nagWork') {
    pomoState = 'idle';
    pomoEndTime = 0;
    savePomo(true, false);
    updatePomoUI();
  }
  savedDraftTaskInput = '';
  const input = document.getElementById('taskInput');
  if (input && !isPrivacyMode) input.value = '';
  applyServerState(data, false);
  showUndoToast(`Put "${heldName}" on hold — ready for another task`, null);
  if (input && !isPrivacyMode) {
    setTimeout(() => input.focus(), 40);
  }
}

async function unparkTask(id) {
  let notes, taskName;
  if (activeState) {
    notes = isPrivacyMode
      ? activeState.notes
      : (document.getElementById('activeNotes')?.value ?? activeState.notes);
    taskName = isPrivacyMode
      ? activeState.taskName
      : (document.getElementById('taskInput')?.value.trim() || activeState.taskName);
  }
  const data = await mutate('POST', '/api/unpark', {
    id,
    timestamp: Date.now(),
    notes,
    taskName
  });
  applyServerState(data, false);
}

async function completeParkedTask(id) {
  const target = (lastData?.parked || []).find(p => p.id === id);
  const data = await mutate('POST', `/api/parked/${id}/complete`, { timestamp: Date.now() });
  if (target?.taskName) {
    const { projName } = parseTaskString(target.taskName);
    expandedProjects.add('unrep_proj_' + projName);
    expandedProjects.add('unrep_task_' + target.taskName);
    saveExpandedState();
  }
  applyServerState(data, false);
  if (target) {
    showUndoToast(`Logged "${maskText(target.taskName)}"`, null);
  }
}

async function discardParkedTask(id) {
  const target = (lastData?.parked || []).find(p => p.id === id);
  if (!target) return;
  const snapshot = { ...target };
  const data = await mutate('POST', `/api/parked/${id}/discard`);
  applyServerState(data, true);
  showUndoToast(`Discarded on-hold task "${maskText(snapshot.taskName)}"`, async () => {
    const restored = await mutate('POST', '/api/parked/restore', { item: snapshot });
    applyServerState(restored, true);
  });
}

// --- API & STATE ---
async function _fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  }
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(tid);
  }
}

async function fetchState() {
  let data = null;
  try {
    const res = await _fetchWithTimeout('/api/state');
    if (!res.ok) throw new Error('Status error');
    data = await res.json();
    setConnectionState(true);
  } catch (err) {
    setConnectionState(false);
    return;
  }
  try {
    applyServerState(data, false);
  } catch (renderErr) {
    console.error('Render error in applyServerState:', renderErr);
  }
}

let rawServerData = null;

function buildScopedState(data) {
  if (!data) return data;
  const wsList = data.settings?.workspaces || [];
  const activeWs = data.settings?.activeWorkspace || 'default';
  const filteredQueue = (data.queue || []).filter(q => (q.workspace || 'default') === activeWs);
  if (wsList.length <= 1) return { ...data, queue: filteredQueue };
  const filteredLogs = (data.logs || []).filter(l => (l.workspace || 'default') === activeWs);
  const filteredParked = (data.parked || []).filter(p => (p.workspace || 'default') === activeWs);
  const scopedActive = (data.active && (data.active.workspace || 'default') === activeWs) ? data.active : null;
  return { ...data, active: scopedActive, logs: filteredLogs, parked: filteredParked, queue: filteredQueue };
}

function applyServerState(data, metaOnly = false) {
  if (!data) return;
  rawServerData = data;
  const scoped = buildScopedState(data);
  activeState = scoped.active;
  lastData = scoped;
  data = scoped;
  knownTasks = Array.from(new Set(data.logs.map(l => l.taskName)));

  const datalist = document.getElementById('knownTasksDatalist');
  if (datalist && !metaOnly) {
    datalist.innerHTML = isPrivacyMode
      ? ''
      : knownTasks.map(t => `<option value="${escapeHtml(t)}"></option>`).join('');
  }

  if (data.pomo && typeof data.pomo.state === 'string') {
    pomoState = data.pomo.state;
    pomoEndTime = Number(data.pomo.endTime) || 0;
    lastNagTime = Number(data.pomo.lastNagTime) || 0;
    pomoCompletedToday = Number(data.pomo.completedToday) || 0;
    savePomo(false);
  }

  if (!initializedDefaultExpands && data.logs.length > 0) {
    initializedDefaultExpands = true;
    if (expandedProjects.size === 0) {
      data.logs
        .filter(l => !l.reported)
        .forEach(l => {
          const { projName } = parseTaskString(l.taskName);
          expandedProjects.add('unrep_proj_' + projName);
        });
      saveExpandedState();
    }
  }

  render(data, metaOnly);
}

async function mutate(method, url, body) {
  const options = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) options.body = JSON.stringify(body);
  try {
    const res = await _fetchWithTimeout(url, options);
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Request failed');
    }
    setConnectionState(true);
    return await res.json();
  } catch (err) {
    if (err.name === 'TypeError') {
      setConnectionState(false);
      showUndoToast('Connection lost — check server or network', null);
    }
    throw err;
  }
}

function handleFilterChange() {
  const sel = document.getElementById('filterSelect');
  if (sel && sel.value === 'today' && currentView !== 'projects') {
    currentView = 'projects';
    document.getElementById('tabProjects')?.classList.add('active');
    document.getElementById('tabWeek')?.classList.remove('active');
    document.getElementById('tabMonth')?.classList.remove('active');
  }
  if (lastData) render(lastData);
}

function getVisibleLogs(data, returnType) {
  const rawSearch = isPrivacyMode
    ? ''
    : (document.getElementById('searchInput')?.value || '').trim().toLowerCase();
  const filter = document.getElementById('filterSelect')?.value || 'all';

  const clearBtn = document.getElementById('clearSearchBtn');
  if (clearBtn) clearBtn.style.display = rawSearch ? 'block' : 'none';

  const todayDate = new Date();
  const applyTodayOnly = filter === 'today' && currentView === 'projects';

  return data.logs.filter(l => {
    const { projName } = parseTaskString(l.taskName);
    const notesStr = String(l.notes || '').toLowerCase();
    if (
      rawSearch &&
      !l.taskName.toLowerCase().includes(rawSearch) &&
      !projName.toLowerCase().includes(rawSearch) &&
      !notesStr.includes(rawSearch)
    ) {
      return false;
    }
    if (filter === 'unreported' && l.reported) return false;
    if (filter === 'reported' && !l.reported) return false;
    if (
      applyTodayOnly &&
      getOverlapMsForDay(l.startTime, l.endTime, l.duration, todayDate) <= 0
    ) {
      return false;
    }
    if (returnType === 'unrep' && l.reported) return false;
    if (returnType === 'rep' && !l.reported) return false;
    return true;
  });
}

function clearSearch() {
  if (isPrivacyMode) return;
  const searchInput = document.getElementById('searchInput');
  if (searchInput) {
    searchInput.value = '';
    if (lastData) render(lastData);
    searchInput.focus();
  }
}

function groupLogsByProject(logs) {
  const groups = {};
  logs.forEach(log => {
    const { projName, specificTask, fullTaskName } = parseTaskString(log.taskName);
    if (!groups[projName]) {
      groups[projName] = {
        taskName: projName,
        totalDuration: 0,
        sessionCount: 0,
        latestTime: log.endTime,
        tasks: {}
      };
    }
    groups[projName].totalDuration += log.duration;
    groups[projName].sessionCount += 1;
    groups[projName].latestTime = Math.max(groups[projName].latestTime, log.endTime);

    if (!groups[projName].tasks[fullTaskName]) {
      groups[projName].tasks[fullTaskName] = {
        fullTaskName,
        specificTask,
        totalDuration: 0,
        latestTime: log.endTime,
        sessions: []
      };
    }
    groups[projName].tasks[fullTaskName].totalDuration += log.duration;
    groups[projName].tasks[fullTaskName].latestTime = Math.max(
      groups[projName].tasks[fullTaskName].latestTime,
      log.endTime
    );
    groups[projName].tasks[fullTaskName].sessions.push(log);
  });

  return Object.values(groups)
    .sort((a, b) => b.latestTime - a.latestTime)
    .map(p => {
      p.tasks = Object.values(p.tasks).sort((a, b) => b.latestTime - a.latestTime);
      p.tasks.forEach(t => t.sessions.sort((a, b) => b.startTime - a.startTime));
      return p;
    });
}

function renderTodayTimeline(active, allLogs, todayMs) {
  const container = document.getElementById('todayTimelineContainer');
  if (!container) return;
  if (!lastData?.settings?.showTimeline || (todayMs <= 0 && !active)) {
    container.style.display = 'none';
    return;
  }
  const now = Date.now();
  const d = new Date(now);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
  const dayEnd = dayStart + 86400000;

  const projColorMap = {};
  let colorIdx = 0;
  const getColor = proj => {
    if (!projColorMap[proj]) {
      projColorMap[proj] = PROJECT_COLORS[colorIdx % PROJECT_COLORS.length];
      colorIdx++;
    }
    return projColorMap[proj];
  };

  const segments = [];
  const pushSpan = (sMs, eMs, durMs, taskName, isLive) => {
    const startClamped = Math.max(dayStart, Number(sMs) || 0);
    const endClamped = Math.min(dayEnd, Number(eMs) || now);
    if (endClamped <= startClamped) return;
    const { projName } = parseTaskString(taskName);
    const color = getColor(projName);
    const leftPct = ((startClamped - dayStart) / 86400000) * 100;
    const widthPct = Math.max(0.6, ((endClamped - startClamped) / 86400000) * 100);
    const mins = getExactMins(durMs || (endClamped - startClamped));
    const label = `${escapeHtml(maskText(taskName))} • ${toTimeInputValue(startClamped)}–${isLive ? 'Now' : toTimeInputValue(endClamped)} (${mins}m)`;
    segments.push(
      `<div class="tl-segment" style="left:${leftPct.toFixed(2)}%;width:${widthPct.toFixed(2)}%;background:${color};" title="${label}"></div>`
    );
  };

  (allLogs || []).forEach(l => {
    const overlap = getOverlapMsForDay(l.startTime, l.endTime, l.duration, d);
    if (overlap > 0) {
      const s = Number(l.startTime) || (Number(l.endTime) - Number(l.duration));
      const e = Number(l.endTime) || (s + Number(l.duration));
      pushSpan(s, e, overlap, l.taskName, false);
    }
  });

  if (active && active.startTime) {
    const effStart = Number(active.originalStartTime || active.startTime);
    const liveMs = getElapsedMs(active, now);
    pushSpan(effStart, now, liveMs, active.taskName, true);
  }

  const nowPct = Math.min(100, Math.max(0, ((now - dayStart) / 86400000) * 100));
  container.style.display = 'block';
  container.innerHTML = `
    <div class="tl-header">
      <span>🕒 Today's 24h Activity Timeline</span>
      <span>${ segments.length } ${ segments.length === 1 ? 'block' : 'blocks' } today</span>
    </div>
    <div class="tl-track">
      ${segments.join('')}
      <div class="tl-now-marker" style="left:${nowPct.toFixed(2)}%;" title="Current time (${toTimeInputValue(now)})"></div>
    </div>
    <div class="tl-ticks">
      <span>12a</span><span>6a</span><span>12p</span><span>6p</span><span>12a</span>
    </div>
  `;
}

function renderRecentTaskQuickChips(active, logs) {
  const row = document.getElementById('recentTasksQuickRow');
  if (!row) return;
  if (active || isPrivacyMode || !logs || logs.length === 0) {
    row.style.display = 'none';
    return;
  }
  const uniqueTasks = [];
  const seen = new Set();
  for (const l of logs) {
    const t = String(l.taskName || '').trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      uniqueTasks.push(t);
      if (uniqueTasks.length >= 3) break;
    }
  }
  if (uniqueTasks.length === 0) {
    row.style.display = 'none';
    return;
  }
  row.style.display = 'flex';
  row.innerHTML = uniqueTasks
    .map(t => {
      const { projName, specificTask } = parseTaskString(t);
      const shortLabel = specificTask && specificTask !== projName ? `${projName}: ${specificTask}` : projName;
      return `<button type="button" class="quick-task-pill" data-task="${escapeHtml(t)}" title="1-Tap Start: ${escapeHtml(t)}">▶ ${escapeHtml(shortLabel.slice(0, 26))}</button>`;
    })
    .join('');
}
document.getElementById('recentTasksQuickRow')?.addEventListener('click', e => {
  const btn = e.target.closest('.quick-task-pill');
  if (btn && btn.dataset.task) {
    startSpecificTask(btn.dataset.task);
  }
});

function renderStats(active, allLogs) {
  let totalMs = 0;
  let todayMs = 0;
  let unreportedMs = 0;
  let weekMs = 0;
  let todayMoney = 0;
  let unrepMoney = 0;
  let weekMoney = 0;

  const todayDate = new Date();
  const currentWeekDays = getWeekBoundaries(0);
  const parkedVirtualLogs = (lastData?.parked || []).map(p => ({
    taskName: p.taskName,
    startTime: p.originalStartTime || p.parkedAt || Date.now(),
    endTime: p.parkedAt || Date.now(),
    duration: p.elapsedMs || 0,
    rate: Number(p.rate) || 0,
    fxRate: p.fxRate,
    reported: false
  }));
  const combinedLogs = [...allLogs, ...parkedVirtualLogs];

  combinedLogs.forEach(log => {
    const r = Number(log.rate) || 0;
    totalMs += log.duration;
    const tOv = getOverlapMsForDay(log.startTime, log.endTime, log.duration, todayDate);
    todayMs += tOv;
    todayMoney += (tOv / 3600000) * r;
    if (!log.reported) {
      unreportedMs += log.duration;
      unrepMoney += (log.duration / 3600000) * r;
    }
    currentWeekDays.forEach(d => {
      const wOv = getOverlapMsForDay(log.startTime, log.endTime, log.duration, d.date);
      weekMs += wOv;
      weekMoney += (wOv / 3600000) * r;
    });
  });

  if (active) {
    const now = Date.now();
    const liveElapsed = getElapsedMs(active, now);
    const effectiveStart = active.originalStartTime || active.startTime;
    const ar = Number(active.rate) || 0;
    totalMs += liveElapsed;
    const tOv = getOverlapMsForDay(effectiveStart, now, liveElapsed, todayDate);
    todayMs += tOv;
    todayMoney += (tOv / 3600000) * ar;
    unreportedMs += liveElapsed;
    unrepMoney += (liveElapsed / 3600000) * ar;
    currentWeekDays.forEach(d => {
      const wOv = getOverlapMsForDay(effectiveStart, now, liveElapsed, d.date);
      weekMs += wOv;
      weekMoney += (wOv / 3600000) * ar;
    });

    checkTaskLimitBanner(active, liveElapsed);
    checkTaskDeadlineBanner(active);
    updateActivePriorReportedBadge(active);

    const longBanner = document.getElementById('longRunningBanner');
    if (longBanner) {
      longBanner.style.display = liveElapsed >= 4 * 3600 * 1000 ? 'flex' : 'none';
    }
  } else {
    checkTaskLimitBanner(null, 0);
    checkTaskDeadlineBanner(null);
    updateActivePriorReportedBadge(null);
    const longBanner = document.getElementById('longRunningBanner');
    if (longBanner) longBanner.style.display = 'none';
  }

  lastComputedTodayMs = todayMs;
  lastComputedUnrepMs = unreportedMs;
  renderTodayTimeline(active, combinedLogs, todayMs);
  renderRecentTaskQuickChips(active, allLogs);

  const goalMode = lastData?.settings?.goalMode || 'money';
  const moneyTarget = Number(lastData?.settings?.dailyMoneyTarget ?? 100);
  const targetMins = lastData?.settings?.dailyTargetMins ?? 360;

  const todayLoggedStrEl = document.getElementById('todayLoggedStr');
  if (todayLoggedStrEl) {
    todayLoggedStrEl.textContent = goalMode === 'money' && todayMoney > 0
      ? `$${todayMoney.toFixed(2)} · ${formatTextDuration(todayMs)}`
      : `${formatTextDuration(todayMs)}`;
  }

  const unrepLoggedStrEl = document.getElementById('unrepLoggedStr');
  if (unrepLoggedStrEl) {
    unrepLoggedStrEl.textContent = goalMode === 'money' && unrepMoney > 0
      ? `$${unrepMoney.toFixed(2)} · ${formatTextDuration(unreportedMs)}`
      : `${formatTextDuration(unreportedMs)}`;
  }

  updateTopOnHoldPill(active, lastData?.parked);

  const targetBarContainer = document.getElementById('targetBarContainer');
  if (targetBarContainer) {
    const fillEl = document.getElementById('targetBarFill');
    const textEl = document.getElementById('targetBarText');
    const pctEl = document.getElementById('targetBarPct');

    if (goalMode === 'money' && moneyTarget > 0) {
      targetBarContainer.style.display = 'block';
      const pct = Math.min(100, Math.round((todayMoney / moneyTarget) * 100));
      const rawPct = Math.round((todayMoney / moneyTarget) * 100);
      if (fillEl) {
        fillEl.style.width = `${pct}%`;
        fillEl.classList.toggle('goal-met', rawPct >= 100);
      }
      if (textEl) {
        textEl.textContent = `Daily Goal ($${todayMoney.toFixed(2)} / $${moneyTarget})`;
      }
      if (pctEl) pctEl.textContent = `${rawPct}%`;
    } else if (targetMins > 0) {
      targetBarContainer.style.display = 'block';
      const targetMs = targetMins * 60000;
      const pct = Math.min(100, Math.round((todayMs / targetMs) * 100));
      const rawPct = Math.round((todayMs / targetMs) * 100);
      if (fillEl) {
        fillEl.style.width = `${pct}%`;
        fillEl.classList.toggle('goal-met', rawPct >= 100);
      }
      if (textEl) {
        textEl.textContent = `Daily Goal (${formatTextDuration(todayMs)} / ${formatTextDuration(targetMs)})`;
      }
      if (pctEl) pctEl.textContent = `${rawPct}%`;
    } else {
      targetBarContainer.style.display = 'none';
    }
  }

  if (typeof updateCurrencyAndPlanUI === 'function') updateCurrencyAndPlanUI(active, allLogs, todayMs, unreportedMs);
  const insightsHtml = buildInsightsAndHeatmapHtml(active, allLogs, weekMs, totalMs);
  const desktopMount = document.getElementById('desktopAnalyticsMount');
  if (desktopMount && desktopMount._lastHtml !== insightsHtml) {
    desktopMount.innerHTML = `<div class="section-divider"><span>Analytics &amp; Activity Heatmap</span></div>` + insightsHtml;
    desktopMount._lastHtml = insightsHtml;
  }
  const topStreakEl = document.getElementById('topStreakStr');
  if (topStreakEl && window._lastComputedStreak !== undefined) {
    const cs = window._lastComputedStreak;
    const bs = window._lastBestStreak || 0;
    topStreakEl.textContent = cs > 0 ? `🔥 ${cs}d` : '🥀 0d';
    const pill = topStreakEl.closest('.streak-pill');
    if (pill) pill.title = bs > 0 ? `Best: ${bs}d — Tap to open Analytics` : 'Tap to open Analytics';
  }

  const copyQuickBtn = document.getElementById('copyUnrepQuickBtn');
  if (copyQuickBtn) {
    copyQuickBtn.style.display = (currentView === 'projects' && unreportedMs > 0) ? 'inline-flex' : 'none';
  }

  const statsModal = document.getElementById('statsModal');
  if (statsModal && statsModal.open) {
    document.getElementById('modalTodayTime').textContent = formatTextDuration(todayMs);
    document.getElementById('modalWeekTime').textContent = formatTextDuration(weekMs);
    document.getElementById('modalUnrepTime').textContent = formatTextDuration(unreportedMs);
    document.getElementById('modalTotalTime').textContent = formatTextDuration(totalMs);
    const mount = document.getElementById('modalAnalyticsMount');
    if (mount) mount.innerHTML = insightsHtml;
  }
}

function copyStatMinutes(which) {
  const ms = which === 'today' ? lastComputedTodayMs : lastComputedUnrepMs;
  const mins = getExactMins(ms);
  copyTextToClipboard(String(mins), `Copied ${mins} minutes to clipboard`);
}

// --- POMODORO & 20M POWER NAP LOGIC ---
function updatePomoUI() {
  const display = document.getElementById('pomoDisplay');
  const countBadge = document.getElementById('pomoCountBadge');
  const btnWork = document.getElementById('pomoBtnWork');
  const btnRest = document.getElementById('pomoBtnRest');
  const btnNap = document.getElementById('pomoBtnNap');
  const btnStop = document.getElementById('pomoBtnStop');

  if (!display) return;

  if (countBadge) {
    if (pomoCompletedToday > 0) {
      countBadge.style.display = 'inline-block';
      countBadge.textContent = `×${pomoCompletedToday}`;
    } else {
      countBadge.style.display = 'none';
    }
  }

  if (pomoState === 'idle') {
    display.textContent = '🍅 Pomodoro';
    display.className = '';
    display.style.color = '';
    btnWork.style.display = 'inline-block';
    btnRest.style.display = 'inline-block';
    if (btnNap) btnNap.style.display = 'inline-block';
    btnStop.style.display = 'none';
    return;
  }

  const now = Date.now();
  const remaining = Math.max(0, pomoEndTime - now);
  const mins = String(Math.floor(remaining / 60000)).padStart(2, '0');
  const secs = String(Math.floor((remaining % 60000) / 1000)).padStart(2, '0');

  btnStop.style.display = 'inline-block';

  if (pomoState === 'work') {
    display.textContent = `🍅 Focus · ${mins}:${secs}`;
    display.className = '';
    display.style.color = 'var(--text)';
    btnWork.style.display = 'none';
    btnRest.style.display = 'inline-block';
    if (btnNap) btnNap.style.display = 'inline-block';
  } else if (pomoState === 'rest') {
    display.textContent = `☕ Break · ${mins}:${secs}`;
    display.className = '';
    display.style.color = 'var(--blue)';
    btnWork.style.display = 'inline-block';
    btnRest.style.display = 'none';
    if (btnNap) btnNap.style.display = 'inline-block';
  } else if (pomoState === 'nap') {
    display.textContent = `⚡ Nap · ${mins}:${secs}`;
    display.className = '';
    display.style.color = 'var(--amber)';
    btnWork.style.display = 'inline-block';
    btnRest.style.display = 'none';
    if (btnNap) btnNap.style.display = 'none';
  } else if (pomoState === 'nagWork') {
    display.textContent = '🚨 Break Time!';
    display.className = 'nagging-text';
    btnWork.style.display = 'none';
    btnRest.style.display = 'inline-block';
    if (btnNap) btnNap.style.display = 'inline-block';
  } else if (pomoState === 'nagRest') {
    display.textContent = '🚨 Back to Work!';
    display.className = 'nagging-text';
    btnWork.style.display = 'inline-block';
    btnRest.style.display = 'none';
    if (btnNap) btnNap.style.display = 'none';
  }
}

async function startPomo(type, incrementCompleted = false) {
  requestNotificationPermission();
  const s = lastData?.settings || {};
  const workMins = s.pomoWork || 40;
  const restMins = s.pomoRest || 10;

  if (type === 'work') {
    pomoState = 'work';
    pomoEndTime = Date.now() + workMins * 60000;

    if (!activeState) {
      const inputEl = document.getElementById('taskInput');
      if (!isPrivacyMode && inputEl.value.trim() === '') {
        inputEl.value = 'Focus Session';
      }
      await startTimer();
    } else if (activeState.isPaused) {
      await togglePause();
    }
  } else if (type === 'nap') {
    pomoState = 'nap';
    pomoEndTime = Date.now() + 20 * 60000;
    if (activeState && !activeState.isPaused) {
      await togglePause();
    }
  } else {
    pomoState = 'rest';
    pomoEndTime = Date.now() + restMins * 60000;
    if (activeState && !activeState.isPaused) {
      await togglePause();
    }
  }

  lastNagTime = Date.now();
  savePomo(true, incrementCompleted);
  updatePomoUI();
  if (lastData) render(lastData, true);
}

async function stopPomo() {
  pomoState = 'idle';
  pomoEndTime = 0;
  savePomo(true, false);
  updatePomoUI();

  if (activeState && !activeState.isPaused) {
    await togglePause();
  } else if (lastData) {
    render(lastData, true);
  }
}

// Tick loop for Pomodoro & Main Clock
setInterval(() => {
  if (pomoState !== 'idle') {
    const now = Date.now();
    const remaining = pomoEndTime - now;
    const autoCycle = Boolean(lastData?.settings?.pomoAutoCycle);

    if (pomoState === 'work' && remaining <= 0) {
      pomoCompletedToday += 1;
      if (autoCycle) {
        notifyUser('Focus Block Complete!', 'Auto-starting your break now.');
        startPomo('rest', true);
      } else {
        pomoState = 'nagWork';
        lastNagTime = now;
        notifyUser('Focus Block Complete!', 'Time to take a break. Click Break to rest.');
        savePomo(true, true);
      }
    } else if ((pomoState === 'rest' || pomoState === 'nap') && remaining <= 0) {
      const wasNap = pomoState === 'nap';
      if (autoCycle && !wasNap) {
        notifyUser('Break is Over!', 'Auto-resuming your focus block.');
        startPomo('work', false);
      } else {
        pomoState = 'nagRest';
        lastNagTime = now;
        notifyUser(
          wasNap ? '20m Power Nap Complete!' : 'Break is Over!',
          'Ready to resume? Click Focus to continue.',
          wasNap
        );
        savePomo(true, false);
      }
    }

    if (pomoState === 'nagWork' || pomoState === 'nagRest') {
      if (now - lastNagTime >= 60000) {
        lastNagTime = now;
        notifyUser(
          pomoState === 'nagWork' ? 'Still working?' : 'Rest finished!',
          pomoState === 'nagWork' ? 'Take your break!' : 'Hop back into your task!',
          pomoState === 'nagRest'
        );
        savePomo(true, false);
      }
    }
    updatePomoUI();
  }

  if (activeState && !activeState.isPaused) {
    const elapsed = getElapsedMs(activeState, Date.now());
    document.getElementById('timerDisplay').textContent = formatHMS(elapsed);
    updateDocumentTitle(activeState);
    if (lastData) renderStats(activeState, lastData.logs);
  }
  checkTaskDeadlineBanner(activeState);
  updateParkedDeadlinesLive();
}, 1000);

// --- RENDER ---
function render(data, metaOnly = false) {
  const mainCard = document.getElementById('mainCard');
  const headerDot = document.getElementById('headerStatusDot');
  const startBtn = document.getElementById('startBtn');
  const activeControls = document.getElementById('activeControls');
  const pauseResumeBtn = document.getElementById('pauseResumeBtn');
  const input = document.getElementById('taskInput');
  const display = document.getElementById('timerDisplay');
  const pausedBadge = document.getElementById('pausedBadge');
  const miniTaskTitle = document.getElementById('miniTaskTitle');

  const activeNotesWrap = document.getElementById('activeNotesWrap');
  const activeNotes = document.getElementById('activeNotes');
  const taskLimitInput = document.getElementById('taskLimitMins');

  const pomoWrap = document.getElementById('pomoWrap');
  const adjMinus = document.getElementById('adjMinus');
  const adjPlus = document.getElementById('adjPlus');
  const quickAdjustConfig = document.getElementById('quickAdjustConfig');

  updatePrivacyUI();
  applyLayoutPreferences(lastData?.settings);



  const pagControls = document.getElementById('paginationControls');
  const expandAllControls = document.getElementById('expandAllControls');
  const pageResetBtn = document.getElementById('pageResetBtn');

  if (currentView === 'week') {
    pagControls.style.display = 'flex';
    if (expandAllControls) expandAllControls.style.display = 'none';
    document.getElementById('pageLabel').textContent =
      weekOffset === 0 ? 'This Week' : `${weekOffset > 0 ? '+' : ''}${weekOffset} Wk`;
    if (pageResetBtn) {
      pageResetBtn.textContent = 'Current';
      pageResetBtn.style.display = weekOffset !== 0 ? 'inline-block' : 'none';
    }
  } else if (currentView === 'month') {
    pagControls.style.display = 'flex';
    if (expandAllControls) expandAllControls.style.display = 'none';
    document.getElementById('pageLabel').textContent = getMonthBoundaries(monthOffset).monthName;
    if (pageResetBtn) {
      pageResetBtn.textContent = 'Current';
      pageResetBtn.style.display = monthOffset !== 0 ? 'inline-block' : 'none';
    }
  } else {
    pagControls.style.display = 'none';
    if (expandAllControls) {
      expandAllControls.style.display = data.logs.length > 0 ? 'flex' : 'none';
    }
  }

  if (data.active) {
    hideSuggestions();
    input.disabled = false;
    if (isPrivacyMode) {
      input.value = maskText(data.active.taskName);
    } else if (document.activeElement !== input) {
      input.value = data.active.taskName;
    }
    startBtn.style.display = 'none';
    activeControls.style.display = 'flex';

    if (miniTaskTitle) miniTaskTitle.textContent = maskText(data.active.taskName);

    if (pomoWrap) pomoWrap.style.display = isPomoDrawerOpen ? 'flex' : 'none';
    adjMinus.style.display = 'flex';
    adjPlus.style.display = 'flex';
    quickAdjustConfig.style.display = 'flex';

    if (taskLimitInput && document.activeElement !== taskLimitInput) {
      taskLimitInput.value = data.active.limitMins > 0 ? data.active.limitMins : '';
    }
    const rateEl = document.getElementById('taskRateInput');
    if (rateEl && document.activeElement !== rateEl) {
      document.getElementById('rateInputWrap')?.classList.remove('rate-error');
      rateEl.value = data.active.rate > 0 ? data.active.rate : '';
      resizeRateInput();
    }

    const toggleNoteBtn = document.getElementById('toggleNoteBtn');
    const hasNoteText = Boolean(data.active.notes && String(data.active.notes).trim());
    if (toggleNoteBtn) {
      toggleNoteBtn.style.display = 'inline-flex';
      toggleNoteBtn.classList.toggle('has-note', hasNoteText);
      toggleNoteBtn.classList.toggle('active', isNoteBoxOpen);
    }
    activeNotesWrap.style.display = isNoteBoxOpen ? 'block' : 'none';
    if (isPrivacyMode) {
      activeNotes.value = data.active.notes ? maskText(data.active.notes) : '';
    } else if (document.activeElement !== activeNotes) {
      activeNotes.value = data.active.notes || '';
    }

    const elapsedNow = getElapsedMs(data.active, Date.now());
    display.textContent = formatHMS(elapsedNow);

    const pausedExtra = document.getElementById('pausedExtraActions');
    if (data.active.isPaused) {
      mainCard.classList.remove('is-running');
      mainCard.classList.add('is-paused');
      if (headerDot) {
        headerDot.className = `status-dot paused ${!isServerConnected ? 'offline' : ''}`;
        headerDot.title = 'Timer Paused';
      }
      pauseResumeBtn.textContent = '▶ Resume';
      pauseResumeBtn.className = 'btn btn-start';
      pausedBadge.style.display = 'block';
      if (pausedExtra) pausedExtra.style.display = 'flex';
      updateDocumentTitle(data.active);
      releaseWakeLock();
    } else {
      mainCard.classList.add('is-running');
      mainCard.classList.remove('is-paused');
      if (headerDot) {
        headerDot.className = `status-dot running ${!isServerConnected ? 'offline' : ''}`;
        headerDot.title = 'Timer Running';
      }
      pauseResumeBtn.textContent = 'Pause';
      pauseResumeBtn.className = 'btn btn-pause';
      pausedBadge.style.display = 'none';
      if (pausedExtra) pausedExtra.style.display = 'none';
      updateDocumentTitle(data.active);
      acquireWakeLock();
    }
  } else {
    const pausedExtra = document.getElementById('pausedExtraActions');
    if (pausedExtra) pausedExtra.style.display = 'none';
    mainCard.classList.remove('is-running', 'is-paused');
    if (headerDot) {
      headerDot.className = `status-dot ${!isServerConnected ? 'offline' : ''}`;
      headerDot.title = 'Idle';
    }
    input.disabled = false;
    if (isPrivacyMode) {
      input.value = savedDraftTaskInput ? maskText(savedDraftTaskInput) : '';
    }
    startBtn.style.display = 'inline-flex';
    activeControls.style.display = 'none';
    pausedBadge.style.display = 'none';
    if (miniTaskTitle) {
      miniTaskTitle.textContent = isPrivacyMode ? 'Standby' : 'Standby (Tap to start)';
    }

    if (pomoWrap) pomoWrap.style.display = isPomoDrawerOpen ? 'flex' : 'none';
    adjMinus.style.display = 'none';
    adjPlus.style.display = 'none';
    quickAdjustConfig.style.display = 'none';

    isNoteBoxOpen = false;
    const toggleNoteBtn = document.getElementById('toggleNoteBtn');
    if (toggleNoteBtn) {
      toggleNoteBtn.style.display = 'none';
      toggleNoteBtn.classList.remove('has-note', 'active');
    }
    activeNotesWrap.style.display = 'none';
    display.textContent = '00:00:00';
    updateDocumentTitle(null);
    releaseWakeLock();
  }

  renderParkedTasks(data.parked, Boolean(data.active));
  renderUpNextQueue(data.queue, Boolean(data.active));
  if (!data.active || data.active.isPaused) dismissIdleTrimBanner();
  updatePomoUI();
  renderStats(data.active, data.logs);

  if (metaOnly && currentView === 'projects') {
    return;
  }

  const allVisibleLogs = getVisibleLogs(data, 'all');
  if (currentView === 'week') {
    renderWeekView(data.active, allVisibleLogs);
  } else if (currentView === 'month') {
    renderMonthView(data.active, allVisibleLogs);
  } else {
    const unrepLogs = getVisibleLogs(data, 'unrep');
    const repLogs = getVisibleLogs(data, 'rep');
    renderProjectsView(data.active, unrepLogs, repLogs);
  }
}

const CHEVRON_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>`;
const PLAY_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>`;
const EDIT_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>`;
const TRASH_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`;
const CHECK_SVG = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
const PLUS_SVG = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`;
const COPY_SVG = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
const MERGE_SVG = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"></polyline><line x1="4" y1="20" x2="21" y2="3"></line><polyline points="21 16 21 21 16 21"></polyline><line x1="15" y1="15" x2="21" y2="21"></line><line x1="4" y1="4" x2="9" y2="9"></line></svg>`;
const TARGET_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="5"></circle><circle cx="12" cy="12" r="1.5"></circle></svg>`;

function hasMultipleSameDaySessions(sessions) {
  if (!sessions || sessions.length < 2) return false;
  const seenDays = new Set();
  for (const s of sessions) {
    const d = new Date(s.startTime);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (seenDays.has(key)) return true;
    seenDays.add(key);
  }
  return false;
}

function renderSessionRows(sessions, isReported) {
  return (
    '<div class="sessions-list-nested">' +
    sessions
      .map(sess => {
        const dateStr = new Date(sess.startTime).toLocaleDateString([], {
          month: 'short',
          day: 'numeric'
        });
        const start = new Date(sess.startTime).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit'
        });
        const end = new Date(sess.endTime).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit'
        });
        const sessMins = getExactMins(sess.duration);
        const noteHtml = sess.notes
          ? `<div class="session-note" data-action="copy-note" data-id="${sess.id}" title="Click to copy note / Task ID">${escapeHtml(maskText(sess.notes))}</div>`
          : '';
        let deadlineBadgeHtml = '';
        if (!isReported && Number(sess.deadlineAt) > 0) {
          const dl = getParkedDeadlineInfo(sess.deadlineAt, Date.now());
          if (dl) {
            const cls = dl.state === 'overdue' ? ' is-overdue' : (dl.state === 'warning' ? ' is-warning' : '');
            const icon = dl.state === 'overdue' ? '🚨' : (dl.state === 'warning' ? '⚠️' : '⏰');
            deadlineBadgeHtml = `<span class="session-deadline-pill${cls}" title="${escapeHtml(dl.text)}">${icon} Due ${escapeHtml(dl.dueLabel)}</span>`;
          }
        }
        return `
          <div class="session-row ${isReported ? 'reported' : ''}">
            <div class="session-left">
              <input
                type="checkbox"
                class="session-checkbox"
                data-action="toggle-report"
                data-id="${sess.id}"
                title="${isReported ? 'Unmark as reported' : 'Mark as reported'}"
                ${isReported ? 'checked' : ''}
              >
              <div class="session-meta">
                <span class="session-time">${dateStr} · ${start} – ${end}${deadlineBadgeHtml}</span>
                ${noteHtml}
              </div>
            </div>
            <div class="session-right">
              <span class="session-duration-pill" data-action="copy-mins" data-mins="${sessMins}" title="Click to copy exact minutes (${sessMins})">${formatHistoryTime(sess.duration)}</span>
              <button class="row-icon-btn play" data-action="continue-session" data-id="${sess.id}" title="${activeState ? 'Switch to & continue this session' : 'Continue session'}">${PLAY_SVG}</button>
              <button class="row-icon-btn edit" data-action="edit-session" data-id="${sess.id}" title="Edit or split session" ${isPrivacyMode ? 'disabled' : ''}>${EDIT_SVG}</button>
              <button class="row-icon-btn delete" data-action="delete-session" data-id="${sess.id}" title="Delete session">${TRASH_SVG}</button>
            </div>
          </div>
        `;
      })
      .join('') +
    '</div>'
  );
}

function renderProjectsView(active, unrepLogs, repLogs) {
  const container = document.getElementById('projectsContainer');
  const isSearching =
    !isPrivacyMode && Boolean((document.getElementById('searchInput')?.value || '').trim());
  let html = '';

  const unrepGroups = groupLogsByProject(unrepLogs);
  if (unrepGroups.length > 0) {
    html += unrepGroups
      .map(p => {
        const projKey = 'unrep_proj_' + p.taskName;
        const isProjExp = isSearching || expandedProjects.has(projKey);
        const safeProjAttr = escapeHtml(p.taskName);
        const displayProjBase = escapeHtml(maskText(p.taskName));
        const projMins = getExactMins(p.totalDuration);

        let tasksHtml = '';
        if (isProjExp) {
          tasksHtml = p.tasks
            .map(t => {
              const taskKey = 'unrep_task_' + t.fullTaskName;
              const isTaskExp = isSearching || expandedProjects.has(taskKey);
              const safeTaskAttr = escapeHtml(t.fullTaskName);
              const displayTaskBase = escapeHtml(maskText(t.specificTask || p.taskName));
              const sessHtml = isTaskExp ? renderSessionRows(t.sessions, false) : '';
              const canMerge = hasMultipleSameDaySessions(t.sessions);
              const taskMins = getExactMins(t.totalDuration);

              return `
                <div class="task-group">
                  <div class="task-header" data-action="toggle-expand" data-key="${escapeHtml(taskKey)}">
                    <div class="task-header-left">
                      <span class="chevron ${isTaskExp ? 'expanded' : ''}">${CHEVRON_SVG}</span>
                      <span class="task-name-text">${displayTaskBase}</span>
                      <span class="task-duration-label" data-action="copy-mins" data-mins="${taskMins}" title="Click to copy exact minutes (${taskMins})">${formatHistoryTime(t.totalDuration)}</span>
                    </div>
                    <div class="task-actions">
                      ${
                        canMerge
                          ? `<button class="btn-chip" data-action="merge-task" data-task="${safeTaskAttr}" data-reported="false" title="Combine same-day sessions into one entry">${MERGE_SVG}</button>`
                          : ''
                      }
                      <button class="btn-chip" data-action="rename-task" data-task="${safeTaskAttr}" title="Rename or merge this task" ${isPrivacyMode ? 'disabled' : ''}>
                        ${EDIT_SVG}
                      </button>
                      <button class="btn-chip" data-action="copy-task" data-task="${safeTaskAttr}" title="Copy task summary to clipboard">
                        ${COPY_SVG}
                      </button>
                      <button class="btn-chip report-chip" data-action="batch-report" data-task="${safeTaskAttr}" title="Mark all sessions in this task as ${(escapeHtml(lastData?.settings?.reportingLabel || 'Reported')).toLowerCase()}">
                        ${CHECK_SVG} ${escapeHtml(lastData?.settings?.reportingLabel || 'Report')}
                      </button>
                      <button class="btn-chip task-checkpoint-chip" data-action="checkpoint-task" data-task="${safeTaskAttr}" title="Mark today's hours as ${(escapeHtml(lastData?.settings?.reportingLabel || 'Reported')).toLowerCase()} (copies minutes) &amp; keep task On Hold for next day">
                        📌 Keep
                      </button>
                      <button class="btn-chip" data-action="start-task" data-task="${safeTaskAttr}" title="${active ? 'Save current & switch to this task' : 'Start new session for this task'}">
                        ${PLUS_SVG} ${active ? 'Switch' : 'Start'}
                      </button>
                    </div>
                  </div>
                  ${sessHtml}
                </div>
              `;
            })
            .join('');
        }

        return `
          <div class="project-group">
            <div class="project-header" data-action="toggle-expand" data-key="${escapeHtml(projKey)}">
              <div class="project-header-left">
                <span class="chevron ${isProjExp ? 'expanded' : ''}">${CHEVRON_SVG}</span>
                <span class="project-title">${displayProjBase}</span>
                <span class="project-badge">${p.tasks.length} ${p.tasks.length === 1 ? 'task' : 'tasks'}</span>
                ${buildProjectCapBadgeHtml(p.taskName)}
              </div>
              <div class="project-stats">
                <span class="project-duration" data-action="copy-mins" data-mins="${projMins}" title="Click to copy exact project minutes (${projMins})">${formatHistoryTime(p.totalDuration)}</span>
                <button class="row-icon-btn" data-action="project-budget" data-project="${safeProjAttr}" title="Set project hour or budget cap" ${isPrivacyMode ? 'disabled' : ''}>${TARGET_SVG}</button>
                <button class="row-icon-btn edit" data-action="rename-project" data-project="${safeProjAttr}" title="Rename or merge project" ${isPrivacyMode ? 'disabled' : ''}>${EDIT_SVG}</button>
                <button class="row-icon-btn" data-action="copy-project" data-project="${safeProjAttr}" title="Copy project report summary">${COPY_SVG}</button>
                <button class="row-icon-btn play" data-action="report-project" data-project="${safeProjAttr}" title="Mark entire project as reported">${CHECK_SVG}</button>
                <button class="row-icon-btn delete" data-action="delete-project" data-project="${safeProjAttr}" data-reported="false" title="Delete unreported sessions in project">${TRASH_SVG}</button>
              </div>
            </div>
            ${tasksHtml}
          </div>
        `;
      })
      .join('');
  } else if (repLogs.length === 0) {
    html += `
      <div class="empty-state">
        No sessions match. Enter a project &amp; task above to start tracking, or click <b>+</b> in the header to log a past session.
      </div>
    `;
  }

  if (repLogs.length > 0) {
    const sevenDaysAgo = Date.now() - 7 * 86400000;
    const recentRep = (isSearching || showAllOlderReported)
      ? repLogs
      : repLogs.filter(l => (Number(l.endTime) || Number(l.startTime) || 0) >= sevenDaysAgo);
    const hiddenRepCount = repLogs.length - recentRep.length;
    const displayRep = recentRep.length > 0 ? recentRep : repLogs;
    const repBaseWord = (lastData?.settings?.reportingLabel && String(lastData.settings.reportingLabel).trim()) || 'Reported';
    const subLabel = (!isSearching && !showAllOlderReported && hiddenRepCount > 0)
      ? `${repBaseWord} Sessions (Last 7 Days)`
      : `${repBaseWord} Sessions`;

    html += `<div class="section-divider"><span>${subLabel}</span></div>`;

    const repGroups = groupLogsByProject(displayRep);
    html += repGroups
      .map(p => {
        const projKey = 'rep_proj_' + p.taskName;
        const isProjExp = isSearching || expandedProjects.has(projKey);
        const safeProjAttr = escapeHtml(p.taskName);
        const displayProjBase = escapeHtml(maskText(p.taskName));
        const projMins = getExactMins(p.totalDuration);

        let tasksHtml = '';
        if (isProjExp) {
          tasksHtml = p.tasks
            .map(t => {
              const taskKey = 'rep_task_' + t.fullTaskName;
              const isTaskExp = isSearching || expandedProjects.has(taskKey);
              const safeTaskAttr = escapeHtml(t.fullTaskName);
              const displayTaskBase = escapeHtml(maskText(t.specificTask || p.taskName));
              const sessHtml = isTaskExp ? renderSessionRows(t.sessions, true) : '';
              const taskMins = getExactMins(t.totalDuration);

              return `
                <div class="task-group">
                  <div class="task-header" data-action="toggle-expand" data-key="${escapeHtml(taskKey)}">
                    <div class="task-header-left">
                      <span class="chevron ${isTaskExp ? 'expanded' : ''}">${CHEVRON_SVG}</span>
                      <span class="task-name-text">${displayTaskBase}</span>
                    </div>
                    <div class="task-actions">
                      <span class="task-duration-label" data-action="copy-mins" data-mins="${taskMins}" title="Click to copy exact minutes (${taskMins})">${formatHistoryTime(t.totalDuration)}</span>
                      <button class="btn-chip" data-action="rename-task" data-task="${safeTaskAttr}" title="Rename or merge this task" ${isPrivacyMode ? 'disabled' : ''}>
                        ${EDIT_SVG}
                      </button>
                      <button class="btn-chip" data-action="start-task" data-task="${safeTaskAttr}" title="${active ? 'Save current & switch to this task' : 'Start new session for this task'}">
                        ${PLUS_SVG} ${active ? 'Switch' : 'Start'}
                      </button>
                    </div>
                  </div>
                  ${sessHtml}
                </div>
              `;
            })
            .join('');
        }

        return `
          <div class="project-group reported-group">
            <div class="project-header" data-action="toggle-expand" data-key="${escapeHtml(projKey)}">
              <div class="project-header-left">
                <span class="chevron ${isProjExp ? 'expanded' : ''}">${CHEVRON_SVG}</span>
                <span class="project-title">${displayProjBase}</span>
                <span class="project-badge">${p.sessionCount}</span>
                ${buildProjectCapBadgeHtml(p.taskName)}
              </div>
              <div class="project-stats">
                <span class="project-duration" data-action="copy-mins" data-mins="${projMins}" title="Click to copy exact project minutes (${projMins})">${formatHistoryTime(p.totalDuration)}</span>
                <button class="row-icon-btn" data-action="project-budget" data-project="${safeProjAttr}" title="Set project hour or budget cap" ${isPrivacyMode ? 'disabled' : ''}>${TARGET_SVG}</button>
                <button class="row-icon-btn edit" data-action="rename-project" data-project="${safeProjAttr}" title="Rename or merge project" ${isPrivacyMode ? 'disabled' : ''}>${EDIT_SVG}</button>
                <button class="row-icon-btn delete" data-action="delete-project" data-project="${safeProjAttr}" data-reported="true" title="Delete reported sessions in project">${TRASH_SVG}</button>
              </div>
            </div>
            ${tasksHtml}
          </div>
        `;
      })
      .join('');
    if (!isSearching && (hiddenRepCount > 0 || showAllOlderReported)) {
      const btnText = showAllOlderReported
        ? '🔼 Show Only Last 7 Days of Reported Sessions'
        : `📂 Show ${hiddenRepCount} Older Reported ${hiddenRepCount === 1 ? 'Session' : 'Sessions'}`;
      html += `<button class="btn-subtle btn-older-rep" data-action="toggle-older-rep">${btnText}</button>`;
    }
  }

  container.innerHTML = html;
}

// Event Delegation for Projects Container
document.getElementById('projectsContainer').addEventListener('click', e => {
  const checkbox = e.target.closest('input[data-action="toggle-report"]');
  if (checkbox) {
    e.stopPropagation();
    const id = parseInt(checkbox.dataset.id, 10);
    toggleReported(id, checkbox.checked);
    return;
  }

  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) return;

  const action = actionEl.dataset.action;
  if (action === 'toggle-older-rep') {
    e.stopPropagation();
    showAllOlderReported = !showAllOlderReported;
    if (lastData) render(lastData);
  } else if (action === 'toggle-day-drill') {
    toggleDayDrill(actionEl.dataset.day);
  } else if (action === 'toggle-expand') {
    toggleExpand(actionEl.dataset.key);
  } else if (action === 'copy-mins') {
    e.stopPropagation();
    const mins = actionEl.dataset.mins;
    copyTextToClipboard(String(mins), `Copied ${mins} minutes to clipboard`);
  } else if (action === 'copy-note') {
    e.stopPropagation();
    const id = parseInt(actionEl.dataset.id, 10);
    const log = lastData?.logs?.find(l => l.id === id);
    if (log && log.notes) {
      copyTextToClipboard(log.notes, 'Copied session note to clipboard');
    }
  } else if (action === 'checkpoint-task') {
    e.stopPropagation();
    checkpointReportTaskGroup(actionEl.dataset.task);
  } else if (action === 'batch-report') {
    e.stopPropagation();
    batchReportTask(actionEl.dataset.task);
  } else if (action === 'report-project') {
    e.stopPropagation();
    batchReportProject(actionEl.dataset.project);
  } else if (action === 'copy-project') {
    e.stopPropagation();
    copyProjectSummary(actionEl.dataset.project);
  } else if (action === 'copy-task') {
    e.stopPropagation();
    copyTaskSummary(actionEl.dataset.task);
  } else if (action === 'project-budget') {
    e.stopPropagation();
    if (!isPrivacyMode) openProjectBudgetModal(actionEl.dataset.project);
  } else if (action === 'rename-project') {
    e.stopPropagation();
    if (!isPrivacyMode) openBulkRename('project', actionEl.dataset.project);
  } else if (action === 'rename-task') {
    e.stopPropagation();
    if (!isPrivacyMode) openBulkRename('task', actionEl.dataset.task);
  } else if (action === 'merge-task') {
    e.stopPropagation();
    mergeTaskSessions(actionEl.dataset.task, actionEl.dataset.reported === 'true');
  } else if (action === 'delete-project') {
    e.stopPropagation();
    deleteProjectGroup(actionEl.dataset.project, actionEl.dataset.reported === 'true');
  } else if (action === 'start-task') {
    e.stopPropagation();
    startSpecificTask(actionEl.dataset.task);
  } else if (action === 'continue-session') {
    e.stopPropagation();
    continueSession(parseInt(actionEl.dataset.id, 10));
  } else if (action === 'edit-session') {
    e.stopPropagation();
    if (!isPrivacyMode) openEdit(parseInt(actionEl.dataset.id, 10));
  } else if (action === 'delete-session') {
    e.stopPropagation();
    deleteSession(parseInt(actionEl.dataset.id, 10));
  }
});

// --- PROJECT BREAKDOWN BAR FOR WEEK & MONTH VIEWS ---
function renderProjectBreakdownCard(projectMap, totalMs) {
  const entries = Object.entries(projectMap)
    .filter(([, ms]) => ms > 0)
    .sort((a, b) => b[1] - a[1]);
  if (entries.length === 0 || totalMs <= 0) return '';

  const segments = entries
    .map(([proj, ms], idx) => {
      const pct = Math.max(1, Math.round((ms / totalMs) * 100));
      const color = PROJECT_COLORS[idx % PROJECT_COLORS.length];
      const displayProj = escapeHtml(maskText(proj));
      return `<div class="stacked-segment" style="width:${pct}%; background:${color};" title="${displayProj}: ${formatTextDuration(ms)} (${pct}%)"></div>`;
    })
    .join('');

  const legend = entries
    .map(([proj, ms], idx) => {
      const pct = Math.round((ms / totalMs) * 100);
      const color = PROJECT_COLORS[idx % PROJECT_COLORS.length];
      const displayProj = escapeHtml(maskText(proj));
      const projMins = getExactMins(ms);
      return `
        <div class="legend-item">
          <span class="legend-dot" style="background:${color};"></span>
          <span>${displayProj}</span>
          <span class="legend-meta">${formatTextDuration(ms)} (${projMins}m · ${pct}%)</span>
        </div>
      `;
    })
    .join('');

  return `
    <div class="breakdown-card">
      <div class="breakdown-title">Project Distribution</div>
      <div class="stacked-bar">${segments}</div>
      <div class="breakdown-legend">${legend}</div>
    </div>
  `;
}

// --- WEEK & MONTH VIEWS (WITH CROSS-MIDNIGHT PRECISION & GOAL MARKERS) ---
function getWeekBoundaries(offset) {
  const now = new Date();
  const day = now.getDay();
  const wsDay = [0, 1, 6].includes(Number(lastData?.settings?.weekStartDay)) ? Number(lastData.settings.weekStartDay) : 6;
  const daysSinceStart = (day - wsDay + 7) % 7;

  const startOfThisWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceStart);
  startOfThisWeek.setDate(startOfThisWeek.getDate() + offset * 7);

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(startOfThisWeek);
    d.setDate(d.getDate() + i);
    days.push({ date: d, totalMs: 0 });
  }
  return days;
}

const expandedDrillDays = new Set();

function toggleDayDrill(dayKey) {
  if (!dayKey) return;
  if (expandedDrillDays.has(dayKey)) expandedDrillDays.delete(dayKey);
  else expandedDrillDays.add(dayKey);
  if (lastData) render(lastData);
}

function getCombinedLogsWithParked(logs) {
  const filter = document.getElementById('filterSelect')?.value || 'all';
  if (filter === 'reported') return logs;
  const rawSearch = isPrivacyMode
    ? ''
    : (document.getElementById('searchInput')?.value || '').trim().toLowerCase();
  const parkedVirtual = (lastData?.parked || [])
    .filter(p => {
      if (!rawSearch) return true;
      const { projName } = parseTaskString(p.taskName);
      return (
        p.taskName.toLowerCase().includes(rawSearch) ||
        projName.toLowerCase().includes(rawSearch) ||
        String(p.notes || '').toLowerCase().includes(rawSearch)
      );
    })
    .map(p => ({
      id: p.id,
      taskName: `${p.taskName} (On Hold)`,
      startTime: p.originalStartTime || p.parkedAt || Date.now(),
      endTime: p.parkedAt || Date.now(),
      duration: p.elapsedMs || 0,
      notes: p.notes || '',
      reported: false
    }));
  return [...logs, ...parkedVirtual];
}

function buildDayDrillHtml(dayDate, logs, active) {
  const items = [];
  logs.forEach(l => {
    const ov = getOverlapMsForDay(l.startTime, l.endTime, l.duration, dayDate);
    if (ov > 0) {
      const st = new Date(Math.max(l.startTime, new Date(dayDate.getFullYear(), dayDate.getMonth(), dayDate.getDate()).getTime()))
        .toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      items.push({ taskName: l.taskName, timeStr: st, durMs: ov, sortTs: l.startTime });
    }
  });
  if (active) {
    const now = Date.now();
    const liveMs = getElapsedMs(active, now);
    const effStart = active.originalStartTime || active.startTime;
    const ov = getOverlapMsForDay(effStart, now, liveMs, dayDate);
    if (ov > 0) {
      items.push({
        taskName: `${active.taskName} (${active.isPaused ? 'Paused' : 'Active'})`,
        timeStr: 'Live',
        durMs: ov,
        sortTs: now
      });
    }
  }
  items.sort((a, b) => b.sortTs - a.sortTs);
  if (items.length === 0) return '';
  return `<div class="day-drill-panel">${items
    .map(
      it => `<div class="day-drill-item">
        <span class="day-drill-task">${escapeHtml(maskText(it.taskName))}</span>
        <span class="day-drill-meta"><span>${escapeHtml(it.timeStr)}</span><span class="day-drill-dur">${formatTextDuration(it.durMs)}</span></span>
      </div>`
    )
    .join('')}</div>`;
}

function renderWeekView(active, rawLogs) {
  const logs = getCombinedLogsWithParked(rawLogs);
  const container = document.getElementById('projectsContainer');
  const days = getWeekBoundaries(weekOffset);
  const prevWeek = getWeekBoundaries(weekOffset - 1);
  const projectMap = {};

  logs.forEach(log => {
    const { projName } = parseTaskString(log.taskName);
    days.forEach(d => {
      const overlap = getOverlapMsForDay(log.startTime, log.endTime, log.duration, d.date);
      if (overlap > 0) {
        d.totalMs += overlap;
        projectMap[projName] = (projectMap[projName] || 0) + overlap;
      }
    });
    prevWeek.forEach(pd => {
      const overlap = getOverlapMsForDay(log.startTime, log.endTime, log.duration, pd.date);
      if (overlap > 0) pd.totalMs += overlap;
    });
  });

  if (active) {
    const now = Date.now();
    const liveMs = getElapsedMs(active, now);
    const effectiveStart = active.originalStartTime || active.startTime;
    const { projName } = parseTaskString(active.taskName);
    days.forEach(d => {
      const overlap = getOverlapMsForDay(effectiveStart, now, liveMs, d.date);
      if (overlap > 0) {
        d.totalMs += overlap;
        projectMap[projName] = (projectMap[projName] || 0) + overlap;
      }
    });
  }

  const targetMs = (lastData?.settings?.dailyTargetMins || 0) * 60000;
  const maxMs = Math.max(1, targetMs, ...days.map(d => d.totalMs));
  const weeklyTotal = days.reduce((sum, d) => sum + d.totalMs, 0);
  const prevWeekTotal = prevWeek.reduce((sum, d) => sum + d.totalMs, 0);
  const activeDays = days.filter(d => d.totalMs > 0);
  const goalMetCount = targetMs > 0 ? activeDays.filter(d => d.totalMs >= targetMs).length : 0;

  // Compute Week-over-Week Delta & Daily Average
  const diffMs = weeklyTotal - prevWeekTotal;
  const diffSign = diffMs >= 0 ? '+' : '-';
  const diffFormatted = `${diffSign}${formatTextDuration(Math.abs(diffMs))}`;
  const diffColor = diffMs >= 0 ? '#3fb950' : '#f85149';
  const avgDivisor = weekOffset === 0 ? Math.max(1, activeDays.length || 1) : 7;
  const dailyAvgMs = Math.round(weeklyTotal / avgDivisor);

  const weekInsightsHtml = `
    <div class="week-summary">
      <span data-action="copy-mins" data-mins="${getExactMins(weeklyTotal)}" style="cursor:pointer;" title="Click to copy week minutes">Week Total: <b>${formatTextDuration(weeklyTotal)}</b></span>
      <span>Daily Avg: <b>${formatTextDuration(dailyAvgMs)}</b></span>
      <span>vs Prev: <b style="color:${diffColor}">${diffFormatted}</b></span>
      <span>${targetMs > 0 ? `Goal Met: <b>${goalMetCount}/7d</b>` : `Active: <b>${activeDays.length}/7d</b>`}</span>
    </div>
  `;

  const breakdownHtml = weeklyTotal > 0 ? renderProjectBreakdownCard(projectMap, weeklyTotal) : '';

  // Always show all 7 days (Sat -> Fri) so Week view feels like a true weekly schedule
  const rows = days
    .map(d => {
      const pct = d.totalMs > 0 ? Math.min(100, Math.round((d.totalMs / maxMs) * 100)) : 0;
      const isToday_ = isSameDay(d.date, new Date());
      const metGoal = targetMs > 0 && d.totalMs >= targetMs;
      const dayMins = getExactMins(d.totalMs);
      const label = d.date.toLocaleDateString([], {
        weekday: 'short',
        month: 'short',
        day: 'numeric'
      });
      const dayKey = `wk_${d.date.getFullYear()}-${d.date.getMonth() + 1}-${d.date.getDate()}`;
      const hasLogs = d.totalMs > 0;
      const isExp = hasLogs && expandedDrillDays.has(dayKey);
      const drillHtml = isExp ? buildDayDrillHtml(d.date, logs, active) : '';
      return `
        <div class="week-row ${isToday_ ? 'today' : ''} ${metGoal ? 'goal-met-row' : ''} ${hasLogs ? 'has-logs' : ''} ${isExp ? 'expanded' : ''}" ${hasLogs ? `data-action="toggle-day-drill" data-day="${dayKey}" title="Click to view sessions for ${label}"` : ''} style="${!hasLogs ? 'opacity:0.55;' : ''}">
          <span class="week-label">${hasLogs ? `<span class="day-chevron">${CHEVRON_SVG}</span>` : ''}${label}${isToday_ ? '<span class="today-tag">TODAY</span>' : ''}</span>
          <div class="week-bar-track"><div class="week-bar-fill ${metGoal ? 'goal-met' : ''}" style="width:${pct}%"></div></div>
          <span class="week-duration" data-action="copy-mins" data-mins="${dayMins}" style="cursor:pointer;" title="Click to copy ${dayMins} minutes">${metGoal ? '<span class="goal-check" title="Daily Goal Met">✓</span>' : ''}${formatTextDuration(d.totalMs)}</span>
        </div>
        ${drillHtml}
      `;
    })
    .join('');

  container.innerHTML = `
    ${weekInsightsHtml}
    ${breakdownHtml}
    ${rows}
  `;
}


function getMonthBoundaries(offset) {
  const now = new Date();
  const targetMonth = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const daysInMonth = new Date(targetMonth.getFullYear(), targetMonth.getMonth() + 1, 0).getDate();

  const days = [];
  for (let i = 1; i <= daysInMonth; i++) {
    days.push({
      date: new Date(targetMonth.getFullYear(), targetMonth.getMonth(), i),
      totalMs: 0
    });
  }
  return {
    days,
    monthName: targetMonth.toLocaleString('default', { month: 'short', year: 'numeric' })
  };
}


function buildInsightsAndHeatmapHtml(active, allLogs, weekMs = 0, totalMs = 0) {
  const dayMap = new Map();
  const hourBuckets = new Array(24).fill(0);
  const now = Date.now();

  const addSpan = (startMs, endMs, actualDurMs) => {
    if (!startMs || !endMs || endMs <= startMs || !actualDurMs || actualDurMs <= 0) return;
    const totalSpan = Math.max(1, endMs - startMs);
    const ratio = Math.min(1, actualDurMs / totalSpan);
    let cur = startMs;
    while (cur < endMs) {
      const d = new Date(cur);
      const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const nextDay = dayStart + 86400000;
      const chunkEnd = Math.min(endMs, nextDay);
      const scaledDur = Math.round((chunkEnd - cur) * ratio);
      if (scaledDur > 0) {
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        dayMap.set(key, Math.min(86400000, (dayMap.get(key) || 0) + scaledDur));
        hourBuckets[d.getHours()] += scaledDur;
      }
      cur = chunkEnd;
    }
  };

  (allLogs || []).forEach(l => {
    const dur = Number(l.duration || 0);
    if (dur <= 0 || dur > 16 * 3600000) return;
    const s = Number(l.startTime || 0);
    const e = Number(l.endTime || (s + dur));
    const spanStart = s > 0 ? s : (e - dur);
    const spanEnd = e > spanStart ? e : (spanStart + dur);
    addSpan(spanStart, spanEnd, dur);
  });

  if (active && active.startTime) {
    const s = Number(active.originalStartTime || active.startTime);
    const liveMs = getElapsedMs(active, now);
    addSpan(s, Math.max(s + liveMs, now), liveMs);
  }

  // Compute Current Streak, Best Streak & Best Day
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const fmtKey = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;

  const streakMinMs = Math.max(1, Number(lastData?.settings?.streakMinMins ?? 120)) * 60000;
  let curStreak = 0;
  let probe = new Date(today);
  if ((dayMap.get(fmtKey(probe)) || 0) < streakMinMs) {
    probe.setDate(probe.getDate() - 1);
  }
  while ((dayMap.get(fmtKey(probe)) || 0) >= streakMinMs) {
    curStreak++;
    probe.setDate(probe.getDate() - 1);
  }

  const sortedKeys = Array.from(dayMap.keys()).filter(k => (dayMap.get(k) || 0) >= streakMinMs).sort();
  let bestStreak = 0;
  let run = 0;
  let prevTime = null;
  let bestDayKey = null;
  let bestDayMs = 0;

  sortedKeys.forEach(k => {
    const ms = dayMap.get(k) || 0;
    if (ms > bestDayMs) {
      bestDayMs = ms;
      bestDayKey = k;
    }
    const [y, m, d] = k.split('-').map(Number);
    const t = new Date(y, m - 1, d).getTime();
    if (prevTime !== null && Math.round((t - prevTime) / 86400000) === 1) {
      run++;
    } else {
      run = 1;
    }
    if (run > bestStreak) bestStreak = run;
    prevTime = t;
  });
  if (curStreak > bestStreak) bestStreak = curStreak;
  window._lastComputedStreak = curStreak;
  window._lastBestStreak = bestStreak;

  // Peak Hour
  let peakHr = 0;
  let peakMs = 0;
  hourBuckets.forEach((ms, hr) => {
    if (ms > peakMs) {
      peakMs = ms;
      peakHr = hr;
    }
  });
  const fmtHour = h => {
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 || 12;
    return `${h12}:00 ${ampm}`;
  };
  const peakLabel = peakMs > 0 ? `${fmtHour(peakHr)} – ${fmtHour((peakHr + 1) % 24)}` : 'No data yet';
  const bestDayLabel = bestDayKey ? `${formatTextDuration(bestDayMs)}` : '0m';

  // Activity Heatmap aligned dynamically to user's Week Starts On setting (Sat=6, Sun=0, Mon=1)
  const wkStart = [0, 1, 6].includes(Number(lastData?.settings?.weekStartDay))
    ? Number(lastData.settings.weekStartDay)
    : 6;
  const todayDow = (today.getDay() - wkStart + 7) % 7;
  const totalCols = (window.innerWidth >= 960 && !lastData?.settings?.forceMobileLayout) ? 28 : 14;
  const startOffsetDays = (totalCols - 1) * 7 + todayDow;
  const startDate = new Date(today);
  startDate.setDate(today.getDate() - startOffsetDays);

  const configuredTargetMins = Number(lastData?.settings?.dailyTargetMins) > 0
    ? Number(lastData.settings.dailyTargetMins)
    : 480;
  const targetMs = configuredTargetMins * 60000;
  const targetHoursStr = formatTextDuration(targetMs);
  const cells = [];
  const totalCells = totalCols * 7;

  for (let i = 0; i < totalCells; i++) {
    const cellDate = new Date(startDate);
    cellDate.setDate(startDate.getDate() + i);
    if (cellDate > today) {
      cells.push(`<div class="hm-cell" style="opacity:0.18;pointer-events:none;"></div>`);
      continue;
    }
    const k = fmtKey(cellDate);
    const ms = dayMap.get(k) || 0;
    const mins = getExactMins(ms);
    const pctOfGoal = Math.round((ms / targetMs) * 100);
    let lvl = '';
    if (ms >= 60000) {
      const ratio = ms / targetMs;
      if (ratio >= 1.0) lvl = 'hm-l4';
      else if (ratio >= 0.65) lvl = 'hm-l3';
      else if (ratio >= 0.30) lvl = 'hm-l2';
      else lvl = 'hm-l1';
    }
    const isTodayCell = k === fmtKey(today) ? 'hm-today' : '';
    const niceDate = cellDate.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    cells.push(
      `<div class="hm-cell ${lvl} ${isTodayCell}" data-action="copy-mins" data-mins="${mins}" title="${niceDate}: ${formatTextDuration(ms)} (${mins}m • ${pctOfGoal}% of ${targetHoursStr} Daily Goal — click to copy)"></div>`
    );
  }

  return `
    <div class="insights-strip">
      <div class="insight-card">
        <span class="insight-label">📅 This Week</span>
        <span class="insight-val">${formatTextDuration(weekMs)}</span>
        <span class="insight-sub">Lifetime: ${formatTextDuration(totalMs)}</span>
      </div>
      <div class="insight-card">
        <span class="insight-label">🔥 Active Streak</span>
        <span class="insight-val">${curStreak} ${curStreak === 1 ? 'day' : 'days'}</span>
        <span class="insight-sub">Best: ${bestStreak}d</span>
      </div>
      <div class="insight-card">
        <span class="insight-label">🏆 Best Day</span>
        <span class="insight-val">${bestDayLabel}</span>
        <span class="insight-sub">${bestDayKey || 'Start logging!'}</span>
      </div>
      <div class="insight-card">
        <span class="insight-label">⚡ Peak Focus Hour</span>
        <span class="insight-val">${peakLabel}</span>
        <span class="insight-sub">Most productive slot</span>
      </div>
    </div>
    <div class="heatmap-card">
      <div class="heatmap-header">
        <span>🟩 ${totalCols}-Week Activity Heatmap (Daily Target: ${targetHoursStr})</span>
        <div class="heatmap-legend" title="Color tiers scale strictly to your Daily Target (${targetHoursStr})">
          <span>0%</span>
          <span class="hm-cell" title="0 mins"></span>
          <span class="hm-cell hm-l1" title="1–29% of Daily Goal"></span>
          <span class="hm-cell hm-l2" title="30–64% of Daily Goal"></span>
          <span class="hm-cell hm-l3" title="65–99% of Daily Goal"></span>
          <span class="hm-cell hm-l4" title="100%+ Daily Goal Met!"></span>
          <span>100%+</span>
        </div>
      </div>
      <div class="hm-wrap">
        <div class="hm-dow-col">
          ${(() => {
            const dNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            return [0, 1, 2, 3, 4, 5, 6]
              .map(offset => (offset % 2 === 0 ? `<span>${dNames[(wkStart + offset) % 7]}</span>` : '<span></span>'))
              .join('');
          })()}
        </div>
        <div class="heatmap-grid">${cells.join('')}</div>
      </div>
    </div>
  `;
}

function renderMonthView(active, rawLogs) {
  const logs = getCombinedLogsWithParked(rawLogs);
  const container = document.getElementById('projectsContainer');
  const { days } = getMonthBoundaries(monthOffset);
  const projectMap = {};

  logs.forEach(log => {
    const { projName } = parseTaskString(log.taskName);
    days.forEach(d => {
      const overlap = getOverlapMsForDay(log.startTime, log.endTime, log.duration, d.date);
      if (overlap > 0) {
        d.totalMs += overlap;
        projectMap[projName] = (projectMap[projName] || 0) + overlap;
      }
    });
  });

  if (active) {
    const now = Date.now();
    const liveMs = getElapsedMs(active, now);
    const effectiveStart = active.originalStartTime || active.startTime;
    const { projName } = parseTaskString(active.taskName);
    days.forEach(d => {
      const overlap = getOverlapMsForDay(effectiveStart, now, liveMs, d.date);
      if (overlap > 0) {
        d.totalMs += overlap;
        projectMap[projName] = (projectMap[projName] || 0) + overlap;
      }
    });
  }

  const targetMs = (lastData?.settings?.dailyTargetMins || 0) * 60000;
  const maxMs = Math.max(1, targetMs, ...days.map(d => d.totalMs));
  const monthlyTotal = days.reduce((sum, d) => sum + d.totalMs, 0);
  const activeDays = days.filter(d => d.totalMs > 0);
  const goalMetCount = targetMs > 0 ? activeDays.filter(d => d.totalMs >= targetMs).length : 0;

  if (activeDays.length === 0) {
    container.innerHTML = `
      <div class="week-summary"><span>Month Total: <b>0h 0m</b></span><span>Active Days: <b>0</b></span></div>
      <div class="empty-state">No logged sessions for this month.</div>
    `;
    return;
  }

  const dailyAvgMs = Math.round(monthlyTotal / Math.max(1, activeDays.length));
  const breakdownHtml = renderProjectBreakdownCard(projectMap, monthlyTotal);

  const rows = activeDays
    .map(d => {
      const pct = Math.min(100, Math.round((d.totalMs / maxMs) * 100));
      const isToday_ = isSameDay(d.date, new Date());
      const metGoal = targetMs > 0 && d.totalMs >= targetMs;
      const dayMins = getExactMins(d.totalMs);
      const label = d.date.toLocaleDateString([], {
        weekday: 'short',
        month: 'short',
        day: 'numeric'
      });
      const dayKey = `mo_${d.date.getFullYear()}-${d.date.getMonth() + 1}-${d.date.getDate()}`;
      const isExp = expandedDrillDays.has(dayKey);
      const drillHtml = isExp ? buildDayDrillHtml(d.date, logs, active) : '';
      return `
        <div class="week-row has-logs ${isToday_ ? 'today' : ''} ${metGoal ? 'goal-met-row' : ''} ${isExp ? 'expanded' : ''}" data-action="toggle-day-drill" data-day="${dayKey}" title="Click to view sessions for ${label}">
          <span class="week-label"><span class="day-chevron">${CHEVRON_SVG}</span>${label}${isToday_ ? '<span class="today-tag">TODAY</span>' : ''}</span>
          <div class="week-bar-track"><div class="week-bar-fill ${metGoal ? 'goal-met' : ''}" style="width:${pct}%"></div></div>
          <span class="week-duration" data-action="copy-mins" data-mins="${dayMins}" style="cursor:pointer;" title="Click to copy ${dayMins} minutes">${metGoal ? '<span class="goal-check" title="Daily Goal Met">✓</span>' : ''}${formatTextDuration(d.totalMs)}</span>
        </div>
        ${drillHtml}
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="week-summary">
      <span data-action="copy-mins" data-mins="${getExactMins(monthlyTotal)}" style="cursor:pointer;" title="Click to copy month minutes">Month Total: <b>${formatTextDuration(monthlyTotal)}</b></span>
      <span>Daily Avg: <b>${formatTextDuration(dailyAvgMs)}</b></span>
      <span>Active Days: <b>${activeDays.length}</b></span>
      ${targetMs > 0 ? `<span>Goal Met: <b>${goalMetCount}d</b></span>` : ''}
    </div>
    ${breakdownHtml}
    ${rows}
  `;
}

function switchView(view) {
  currentView = view;
  document.getElementById('tabProjects').classList.toggle('active', view === 'projects');
  document.getElementById('tabWeek').classList.toggle('active', view === 'week');
  document.getElementById('tabMonth').classList.toggle('active', view === 'month');
  const filterSel = document.getElementById('filterSelect');
  if (filterSel && view !== 'projects' && filterSel.value === 'today') {
    filterSel.value = 'all';
  }
  if (lastData) render(lastData);
}

function changePage(delta) {
  if (delta === 0) {
    if (currentView === 'week') weekOffset = 0;
    if (currentView === 'month') monthOffset = 0;
  } else {
    if (currentView === 'week') weekOffset += delta;
    if (currentView === 'month') monthOffset += delta;
  }
  if (lastData) render(lastData);
}

function toggleExpand(id) {
  if (!id) return;
  if (expandedProjects.has(id)) expandedProjects.delete(id);
  else expandedProjects.add(id);
  saveExpandedState();
  if (lastData) render(lastData);
}

function toggleExpandAll() {
  if (!lastData) return;
  const allKeys = [];
  lastData.logs.forEach(l => {
    const { projName, fullTaskName } = parseTaskString(l.taskName);
    const prefix = l.reported ? 'rep' : 'unrep';
    allKeys.push(`${prefix}_proj_${projName}`);
    allKeys.push(`${prefix}_task_${fullTaskName}`);
  });

  const allExpanded = allKeys.length > 0 && allKeys.every(k => expandedProjects.has(k));
  if (allExpanded) {
    expandedProjects.clear();
    document.getElementById('expandAllBtn').textContent = 'Expand All';
  } else {
    allKeys.forEach(k => expandedProjects.add(k));
    document.getElementById('expandAllBtn').textContent = 'Collapse All';
  }
  saveExpandedState();
  render(lastData);
}

// --- CLIPBOARD REPORT SUMMARIES (BULLET LIST & MARKDOWN TABLE) ---
async function copyTextToClipboard(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showUndoToast(label || 'Copied to clipboard', null);
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showUndoToast(label || 'Copied to clipboard', null);
  }
}

function copyProjectSummary(projectName) {
  if (!lastData) return;
  const unrep = lastData.logs.filter(l => {
    const { projName } = parseTaskString(l.taskName);
    return !l.reported && projName === projectName;
  });
  if (unrep.length === 0) return;

  const grouped = groupLogsByProject(unrep)[0];
  if (!grouped) return;

  const projMins = getExactMins(grouped.totalDuration);
  const lines = [
    `Project: ${grouped.taskName} — Total: ${formatTextDuration(grouped.totalDuration)} (${projMins}m)`
  ];
  grouped.tasks.forEach(t => {
    const notes = Array.from(new Set(t.sessions.map(s => s.notes).filter(Boolean)));
    const noteSuffix = notes.length > 0 ? ` (${notes.join('; ')})` : '';
    const tMins = getExactMins(t.totalDuration);
    lines.push(
      `- ${t.specificTask || t.fullTaskName}: ${formatTextDuration(t.totalDuration)} (${tMins}m)${noteSuffix}`
    );
  });

  copyTextToClipboard(lines.join('\n'), `Copied "${maskText(projectName)}" summary`);
}

function copyTaskSummary(fullTaskName) {
  if (!lastData) return;
  const sessions = lastData.logs.filter(l => !l.reported && l.taskName === fullTaskName);
  if (sessions.length === 0) return;
  const total = sessions.reduce((s, l) => s + l.duration, 0);
  const totalMins = getExactMins(total);
  const notes = Array.from(new Set(sessions.map(s => s.notes).filter(Boolean)));
  const noteSuffix = notes.length > 0 ? ` — Notes: ${notes.join('; ')}` : '';
  copyTextToClipboard(
    `${fullTaskName}: ${formatTextDuration(total)} (${totalMins}m)${noteSuffix}`,
    `Copied "${maskText(fullTaskName)}" summary (${totalMins}m)`
  );
}

function copyAllUnreportedSummary(format = 'bullets') {
  if (!lastData) return;
  const unrep = lastData.logs.filter(l => !l.reported);
  if (unrep.length === 0) {
    showUndoToast('No unreported sessions to copy', null);
    return;
  }
  const groups = groupLogsByProject(unrep);
  const totalAll = unrep.reduce((s, l) => s + l.duration, 0);
  const totalAllMins = getExactMins(totalAll);

  if (format === 'table') {
    const rows = [
      '| Project | Task | Duration | Minutes | Notes |',
      '| :--- | :--- | :--- | :--- | :--- |'
    ];
    groups.forEach(p => {
      p.tasks.forEach(t => {
        const notes = Array.from(new Set(t.sessions.map(s => s.notes).filter(Boolean))).join('; ');
        const tMins = getExactMins(t.totalDuration);
        rows.push(
          `| ${p.taskName} | ${t.specificTask || t.fullTaskName} | ${formatTextDuration(t.totalDuration)} | ${tMins}m | ${notes || '—'} |`
        );
      });
    });
    rows.push(`| **Total** | | **${formatTextDuration(totalAll)}** | **${totalAllMins}m** | |`);
    copyTextToClipboard(rows.join('\n'), 'Copied Markdown table report');
    return;
  }

  const lines = [
    `Unreported Work Summary — Total: ${formatTextDuration(totalAll)} (${totalAllMins}m)`,
    ''
  ];
  groups.forEach(p => {
    lines.push(`${p.taskName} (${formatTextDuration(p.totalDuration)} / ${getExactMins(p.totalDuration)}m):`);
    p.tasks.forEach(t => {
      const notes = Array.from(new Set(t.sessions.map(s => s.notes).filter(Boolean)));
      const noteSuffix = notes.length > 0 ? ` [${notes.join('; ')}]` : '';
      lines.push(
        `  • ${t.specificTask || t.fullTaskName}: ${formatTextDuration(t.totalDuration)} (${getExactMins(t.totalDuration)}m)${noteSuffix}`
      );
    });
    lines.push('');
  });

  copyTextToClipboard(lines.join('\n').trim(), 'Copied bullet list report');
}

// --- TIMER & SESSION ACTIONS ---
async function startTimer() {
  const input = document.getElementById('taskInput');
  const rateEl = document.getElementById('taskRateInput');
  const rawName = isPrivacyMode ? savedDraftTaskInput : input.value;
  const taskName = (rawName || '').trim() || 'Task';
  let rate = parseFloat(rateEl?.value);
  if (isNaN(rate) || rate <= 0) {
    const modeRate = getMostFrequentProjectRate(taskName);
    if (modeRate !== null && rateEl && !rateEl.value.trim()) {
      rate = modeRate;
      rateEl.value = modeRate;
    } else {
      triggerRateError();
      return;
    }
  }
  document.getElementById('rateInputWrap')?.classList.remove('rate-error');
  const { projName } = parseTaskString(taskName);
  expandedProjects.add('unrep_proj_' + projName);
  expandedProjects.add('unrep_task_' + taskName);
  saveExpandedState();

  const now = Date.now();
  let deadlineAt = 0;
  if (pendingDeadlineOffsetMs > 0) {
    deadlineAt = now + pendingDeadlineOffsetMs;
  } else if (pendingDeadlineAt > now) {
    deadlineAt = pendingDeadlineAt;
  }
  const data = await mutate('POST', '/api/start', {
    taskName,
    rate,
    deadlineAt,
    holdCurrent: Boolean(activeState && activeState.isPaused),
    clientId: now,
    timestamp: now
  });
  if (deadlineAt > 0 && data?.active?.id) {
    deadlineInitialSpanMs[`${data.active.id}_${Math.floor(deadlineAt)}`] = deadlineAt - now;
  }
  pendingDeadlineAt = 0;
  pendingDeadlineOffsetMs = 0;
  isDeadlineDrawerOpen = false;
  const drawer = document.getElementById('deadlineDrawer');
  if (drawer) drawer.style.display = 'none';
  applyServerState(data, false);
}

async function discardTimer() {
  if (!activeState) return;
  const snapshot = { ...activeState };
  const data = await mutate('POST', '/api/discard');
  if (pomoState === 'work' || pomoState === 'nagWork') {
    pomoState = 'idle';
    pomoEndTime = 0;
    savePomo(false);
    updatePomoUI();
  }
  applyServerState(data, true);

  showUndoToast(`Discarded "${maskText(snapshot.taskName)}" timer`, async () => {
    const restored = await mutate('POST', '/api/restore-active', { active: snapshot });
    applyServerState(restored, true);
  });
}


function toggleNotesInput() {
  if (!activeState) return;
  isNoteBoxOpen = !isNoteBoxOpen;
  const wrap = document.getElementById('activeNotesWrap');
  const btn = document.getElementById('toggleNoteBtn');
  if (wrap) wrap.style.display = isNoteBoxOpen ? 'block' : 'none';
  if (btn) btn.classList.toggle('active', isNoteBoxOpen);
  if (isNoteBoxOpen && !isPrivacyMode) {
    document.getElementById('activeNotes')?.focus();
  }
}

function debouncedSaveNotes() {
  if (isPrivacyMode) return;
  clearTimeout(notesTimeout);
  notesTimeout = setTimeout(() => {
    saveActiveNotes();
  }, 400);
}

async function saveActiveNotes() {
  if (!activeState) return;
  const notes = isPrivacyMode
    ? activeState.notes
    : document.getElementById('activeNotes').value;
  const taskName = isPrivacyMode
    ? activeState.taskName
    : document.getElementById('taskInput').value.trim() || activeState.taskName;
  const limitMins = parseInt(document.getElementById('taskLimitMins')?.value, 10) || 0;
  const rawRate = parseFloat(document.getElementById('taskRateInput')?.value);
  const rate = !isNaN(rawRate) && rawRate >= 0 ? rawRate : (activeState.rate || 0);

  const data = await mutate('POST', '/api/active-notes', { notes, taskName, limitMins, rate });
  activeState = data.active;
  lastData = data;
  const miniTaskTitle = document.getElementById('miniTaskTitle');
  if (miniTaskTitle && activeState) miniTaskTitle.textContent = maskText(activeState.taskName);
  updateDocumentTitle(activeState);
}

async function stopTimer() {
  const notes = isPrivacyMode
    ? activeState?.notes || ''
    : document.getElementById('activeNotes').value;
  const taskName = isPrivacyMode
    ? activeState?.taskName || 'Task'
    : document.getElementById('taskInput').value.trim() || activeState?.taskName || 'Task';
  const data = await mutate('POST', '/api/stop', { timestamp: Date.now(), notes, taskName });

  if (taskName) {
    const { projName } = parseTaskString(taskName);
    expandedProjects.add('unrep_proj_' + projName);
    expandedProjects.add('unrep_task_' + taskName);
    saveExpandedState();
  }

  if (pomoState === 'work' || pomoState === 'nagWork') {
    pomoState = 'idle';
    pomoEndTime = 0;
    savePomo(true, false);
    updatePomoUI();
  }
  applyServerState(data, false);
}

async function togglePause() {
  if (!activeState) return;
  const notes = isPrivacyMode
    ? activeState.notes
    : document.getElementById('activeNotes').value;
  const taskName = isPrivacyMode
    ? activeState.taskName
    : document.getElementById('taskInput').value.trim() || activeState.taskName;
  const endpoint = activeState.isPaused ? '/api/resume' : '/api/pause';
  const data = await mutate('POST', endpoint, { timestamp: Date.now(), notes, taskName });
  applyServerState(data, true);
}

async function adjustTimerCustom(multiplier) {
  const mins = parseInt(document.getElementById('customAdjustMins').value, 10) || 5;
  if (!mins || !activeState) return;
  const deltaMs = Math.round(mins * 60000 * multiplier);
  const data = await mutate('POST', '/api/adjust', { deltaMs, timestamp: Date.now() });
  applyServerState(data, true);
}

async function startSpecificTask(fullTaskName) {
  let rate = getMostFrequentProjectRate(fullTaskName);
  if (rate === null) {
    const input = document.getElementById('taskInput');
    const rateEl = document.getElementById('taskRateInput');
    if (input && !isPrivacyMode) input.value = fullTaskName;
    if (rateEl) rateEl.value = '';
    triggerRateError();
    return;
  }
  const { projName } = parseTaskString(fullTaskName);
  expandedProjects.add('unrep_proj_' + projName);
  expandedProjects.add('unrep_task_' + fullTaskName);
  saveExpandedState();

  const data = await mutate('POST', '/api/start', {
    taskName: fullTaskName,
    rate,
    holdCurrent: Boolean(activeState && activeState.isPaused),
    clientId: Date.now(),
    timestamp: Date.now()
  });
  applyServerState(data, false);
}

async function continueSession(id) {
  const data = await mutate('POST', '/api/continue', {
    logId: id,
    holdCurrent: Boolean(activeState && activeState.isPaused),
    timestamp: Date.now()
  });
  applyServerState(data, false);
}

async function toggleReported(id, checked) {
  const data = await mutate('POST', `/api/logs/${id}/report`, { reported: Boolean(checked) });
  applyServerState(data, false);
  showUndoToast(checked ? 'Session marked as reported' : 'Moved back to unreported', async () => {
    const reverted = await mutate('POST', `/api/logs/${id}/report`, { reported: !checked });
    applyServerState(reverted, false);
  });
}

async function batchReportTask(fullTaskName) {
  const data = await mutate('POST', '/api/report-task', {
    taskName: fullTaskName,
    reported: true
  });
  applyServerState(data, false);
  showUndoToast(`Reported "${maskText(fullTaskName)}"`, async () => {
    const reverted = await mutate('POST', '/api/report-task', {
      taskName: fullTaskName,
      reported: false
    });
    applyServerState(reverted, false);
  });
}

async function batchReportProject(projectName) {
  const data = await mutate('POST', '/api/report-task', {
    projectName,
    reported: true
  });
  applyServerState(data, false);
  showUndoToast(`Reported project "${maskText(projectName)}"`, async () => {
    const reverted = await mutate('POST', '/api/report-task', {
      projectName,
      reported: false
    });
    applyServerState(reverted, false);
  });
}

async function mergeTaskSessions(fullTaskName, isReported) {
  if (!lastData) return;
  const previousLogs = JSON.parse(JSON.stringify(lastData.logs));
  const data = await mutate('POST', '/api/merge-task-sessions', {
    taskName: fullTaskName,
    reported: isReported
  });
  applyServerState(data, false);
  showUndoToast(`Combined same-day sessions for "${maskText(fullTaskName)}"`, async () => {
    const reverted = await mutate('POST', '/api/logs/replace', { logs: previousLogs });
    applyServerState(reverted, false);
  });
}

function openBulkRename(mode, oldName) {
  if (isPrivacyMode) return;
  document.getElementById('renameMode').value = mode;
  document.getElementById('renameOldName').value = oldName;
  document.getElementById('renameNewName').value = oldName;
  document.getElementById('renameModalTitle').textContent =
    mode === 'project' ? `Rename Project "${oldName}"` : `Rename Task`;
  document.getElementById('renameInputLabel').textContent =
    mode === 'project'
      ? 'New Project Name (enter an existing project name to merge)'
      : 'New Task Name (Project: Specific Task)';
  document.getElementById('renameModal').showModal();
  document.getElementById('renameNewName').focus();
  document.getElementById('renameNewName').select();
}

async function saveBulkRename() {
  const mode = document.getElementById('renameMode').value;
  const oldName = document.getElementById('renameOldName').value;
  const newName = document.getElementById('renameNewName').value.trim();
  if (!newName || newName === oldName) {
    document.getElementById('renameModal').close();
    return;
  }

  const previousLogs = lastData ? JSON.parse(JSON.stringify(lastData.logs)) : [];
  const data = await mutate('POST', '/api/rename', { mode, oldName, newName });

  if (mode === 'project') {
    expandedProjects.add('unrep_proj_' + newName);
  } else {
    const { projName } = parseTaskString(newName);
    expandedProjects.add('unrep_proj_' + projName);
    expandedProjects.add('unrep_task_' + newName);
  }
  saveExpandedState();

  document.getElementById('renameModal').close();
  applyServerState(data, false);

  showUndoToast(`Renamed "${maskText(oldName)}" to "${maskText(newName)}"`, async () => {
    const reverted = await mutate('POST', '/api/logs/replace', { logs: previousLogs });
    applyServerState(reverted, false);
  });
}

async function deleteProjectGroup(projectName, isReportedSection) {
  if (!lastData) return;
  const matchingLogs = lastData.logs.filter(l => {
    const { projName } = parseTaskString(l.taskName);
    return projName === projectName && Boolean(l.reported) === Boolean(isReportedSection);
  });
  if (matchingLogs.length === 0) return;

  const data = await mutate(
    'DELETE',
    `/api/projects/${encodeURIComponent(projectName)}?reported=${isReportedSection}`
  );
  applyServerState(data, false);

  showUndoToast(`Deleted ${matchingLogs.length} session(s) in "${maskText(projectName)}"`, async () => {
    const restored = await mutate('POST', '/api/logs/manual', { logs: matchingLogs });
    applyServerState(restored, false);
  });
}

async function deleteSession(id) {
  const deletedLog = lastData?.logs?.find(l => l.id === id);
  const data = await mutate('DELETE', `/api/logs/${id}`);
  applyServerState(data, false);

  if (deletedLog) {
    showUndoToast(`Deleted session (${formatTextDuration(deletedLog.duration)})`, async () => {
      const restored = await mutate('POST', '/api/logs/manual', deletedLog);
      applyServerState(restored, false);
    });
  }
}

// --- AUTOCOMPLETE SUGGESTIONS & LIVE TASK RENAMING ---
function getMatchingProjects(query) {
  const q = query.trim().toLowerCase();
  if (!q) return knownTasks.slice(0, 8);
  return knownTasks.filter(t => t.toLowerCase().includes(q));
}

function hideSuggestions() {
  const dropdown = document.getElementById('suggestDropdown');
  if (!dropdown) return;
  dropdown.style.display = 'none';
  dropdown.innerHTML = '';
  activeSuggestionIndex = -1;
}

function renderSuggestions() {
  if (activeState || isPrivacyMode) {
    hideSuggestions();
    return;
  }
  const input = document.getElementById('taskInput');
  const dropdown = document.getElementById('suggestDropdown');
  const matches = getMatchingProjects(input.value).slice(0, 8);

  if (matches.length === 0 || (matches.length === 1 && matches[0] === input.value.trim())) {
    hideSuggestions();
    return;
  }

  activeSuggestionIndex = -1;
  dropdown.innerHTML = matches
    .map((t, idx) => {
      const { projName, specificTask } = parseTaskString(t);
      return `
        <div class="suggest-item" data-index="${idx}" data-task="${escapeHtml(t)}">
          <span>${escapeHtml(specificTask || t)}</span>
          <span class="suggest-proj-tag">${escapeHtml(projName)}</span>
        </div>
      `;
    })
    .join('');
  dropdown.style.display = 'block';
}

document.getElementById('suggestDropdown').addEventListener('click', e => {
  const item = e.target.closest('.suggest-item');
  if (!item) return;
  selectSuggestion(item.dataset.task);
});

function selectSuggestion(name) {
  if (isPrivacyMode) return;
  const input = document.getElementById('taskInput');
  input.value = name;
  savedDraftTaskInput = name;
  hideSuggestions();
  prefillRateForTask(name);
  input.focus();
}

const taskInputEl = document.getElementById('taskInput');
taskInputEl.addEventListener('input', () => {
  if (isPrivacyMode) return;
  if (activeState) {
    clearTimeout(taskRenameTimeout);
    taskRenameTimeout = setTimeout(() => {
      saveActiveNotes();
    }, 400);
  } else {
    savedDraftTaskInput = taskInputEl.value;
    prefillRateForTask(taskInputEl.value);
    renderSuggestions();
  }
});

taskInputEl.addEventListener('blur', () => {
  if (activeState && !isPrivacyMode) saveActiveNotes();
});

taskInputEl.addEventListener('focus', () => {
  if (!activeState && !isPrivacyMode && knownTasks.length > 0) {
    renderSuggestions();
  }
});

taskInputEl.addEventListener('keydown', e => {
  if (isPrivacyMode) return;
  const dropdown = document.getElementById('suggestDropdown');
  const items = dropdown ? Array.from(dropdown.querySelectorAll('.suggest-item')) : [];

  if (dropdown && dropdown.style.display === 'block' && items.length > 0) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeSuggestionIndex = (activeSuggestionIndex + 1) % items.length;
      items.forEach((el, idx) => el.classList.toggle('active', idx === activeSuggestionIndex));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeSuggestionIndex = (activeSuggestionIndex - 1 + items.length) % items.length;
      items.forEach((el, idx) => el.classList.toggle('active', idx === activeSuggestionIndex));
      return;
    }
    if (e.key === 'Enter' && activeSuggestionIndex >= 0) {
      e.preventDefault();
      selectSuggestion(items[activeSuggestionIndex].dataset.task);
      return;
    }
  }

  if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    if (!activeState) {
      startTimer();
    } else {
      saveActiveNotes();
      taskInputEl.blur();
    }
  }
});


const taskRateEl = document.getElementById('taskRateInput');
if (taskRateEl) {
  resizeRateInput();
  taskRateEl.addEventListener('input', () => {
    document.getElementById('rateInputWrap')?.classList.remove('rate-error');
    resizeRateInput();
    if (activeState) {
      clearTimeout(taskRenameTimeout);
      taskRenameTimeout = setTimeout(() => saveActiveNotes(), 400);
    }
  });
  taskRateEl.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!activeState) startTimer();
      else { saveActiveNotes(); taskRateEl.blur(); }
    }
  });
}

document.addEventListener('click', e => {
  if (!e.target.closest('.input-wrap')) hideSuggestions();
});

// --- TOAST & MODALS (WITH BI-DIRECTIONAL START/END TIME SYNC) ---
function showUndoToast(message, onUndo) {
  clearTimeout(undoToastTimeout);
  document.getElementById('undoToastMsg').textContent = message;
  const toast = document.getElementById('undoToast');
  const undoBtn = document.getElementById('undoToastBtn');
  if (onUndo) {
    if (undoBtn) undoBtn.style.display = 'inline-block';
    undoToastAction = () => {
      onUndo();
      hideUndoToast();
    };
  } else {
    if (undoBtn) undoBtn.style.display = 'none';
    undoToastAction = null;
  }
  toast.style.display = 'flex';
  undoToastTimeout = setTimeout(hideUndoToast, 5500);
}

function hideUndoToast() {
  document.getElementById('undoToast').style.display = 'none';
  undoToastAction = null;
}

function parseHHMM(timeStr) {
  if (!timeStr || !timeStr.includes(':')) return null;
  const [h, m] = timeStr.split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return null;
  return h * 60 + m;
}

function formatHHMMFromMins(totalMins) {
  const norm = ((totalMins % 1440) + 1440) % 1440;
  const h = String(Math.floor(norm / 60)).padStart(2, '0');
  const m = String(norm % 60).padStart(2, '0');
  return `${h}:${m}`;
}

function syncModalTimesFromDuration(prefix) {
  const mins = parseInt(document.getElementById(`${prefix}Mins`).value, 10) || 0;
  if (mins <= 0) return;
  const startEl = document.getElementById(`${prefix}StartTime`);
  const endEl = document.getElementById(`${prefix}EndTime`);
  if (!startEl || !endEl) return;

  if (prefix === 'man') {
    const endMins = parseHHMM(endEl.value) ?? parseHHMM(toTimeInputValue(Date.now()));
    endEl.value = formatHHMMFromMins(endMins);
    startEl.value = formatHHMMFromMins(endMins - mins);
  } else {
    const startMins = parseHHMM(startEl.value);
    if (startMins !== null) {
      endEl.value = formatHHMMFromMins(startMins + mins);
    }
  }
}

function syncModalDurationFromTimes(prefix) {
  const startEl = document.getElementById(`${prefix}StartTime`);
  const endEl = document.getElementById(`${prefix}EndTime`);
  const minsEl = document.getElementById(`${prefix}Mins`);
  if (!startEl || !endEl || !minsEl) return;

  const s = parseHHMM(startEl.value);
  const e = parseHHMM(endEl.value);
  if (s === null || e === null) return;
  let diff = e - s;
  if (diff <= 0) diff += 1440;
  minsEl.value = diff;
}

function setModalDuration(inputId, mins, isRelative) {
  const el = document.getElementById(inputId);
  if (!el) return;
  if (isRelative) {
    const current = parseInt(el.value, 10) || 0;
    el.value = Math.max(1, current + mins);
  } else {
    el.value = mins;
  }
  const prefix = inputId.startsWith('man') ? 'man' : 'edit';
  syncModalTimesFromDuration(prefix);
}

function openFullStats() {
  const dlg = document.getElementById('statsModal');
  dlg.showModal();
  if (lastData) renderStats(activeState, lastData.logs);
}
['statsModal', 'desktopAnalyticsMount'].forEach(id => {
  document.getElementById(id)?.addEventListener('click', e => {
    const copyEl = e.target.closest('[data-action="copy-mins"]');
    if (copyEl) {
      const mins = copyEl.dataset.mins || '0';
      copyTextToClipboard(mins, `Copied ${mins} minutes to clipboard`);
    }
  });
});

function openSettingsModal() {
  const s = lastData?.settings || {};
  document.getElementById('setGoalMode').value = s.goalMode || 'money';
  document.getElementById('setDailyMoneyTarget').value = s.dailyMoneyTarget ?? 100;
  document.getElementById('setDailyTarget').value =
    ((s.dailyTargetMins ?? 360) / 60).toFixed(1).replace(/\.0$/, '');
  document.getElementById('setStreakMinMins').value = s.streakMinMins ?? 120;
  if (document.getElementById('setUsdToEgp')) document.getElementById('setUsdToEgp').value = s.usdToEgp ?? 50;
  document.getElementById('setTimerSide').value = s.timerSide || 'right';
  document.getElementById('setForceMobile').checked = Boolean(s.forceMobileLayout);
  document.getElementById('setShowTimeline').checked = Boolean(s.showTimeline);
  document.getElementById('setShowStatsBar').checked = s.showStatsBar !== false;
  document.getElementById('setShowQuickTasks').checked = s.showQuickTasks !== false;
  document.getElementById('setShowPomodoro').checked = s.showPomodoro !== false;
  document.getElementById('setShowGoalBar').checked = s.showGoalBar !== false;
  document.getElementById('setShowHeatmap').checked = s.showHeatmap !== false;
  if (document.getElementById('setShowReporting')) {
    document.getElementById('setShowReporting').checked = s.showReporting !== false;
  }
  document.getElementById('setPomoWork').value = s.pomoWork ?? 40;
  document.getElementById('setPomoRest').value = s.pomoRest ?? 10;
  document.getElementById('setPomoAutoCycle').checked = Boolean(s.pomoAutoCycle);
  if (document.getElementById('setPomoSound')) document.getElementById('setPomoSound').checked = s.pomoSound !== false;
  if (document.getElementById('setWeekStartDay')) document.getElementById('setWeekStartDay').value = String(s.weekStartDay ?? 6);
  if (document.getElementById('setReportingLabel')) document.getElementById('setReportingLabel').value = s.reportingLabel || 'Reported';
  if (document.getElementById('setIdlePromptMins')) document.getElementById('setIdlePromptMins').value = s.idlePromptMins ?? 25;
  draftCustomPresets = JSON.parse(JSON.stringify(Array.isArray(s.customPresets) ? s.customPresets : []));
  renderCustomPresetsEditor();
  if (document.getElementById('setShowEarnings')) document.getElementById('setShowEarnings').checked = s.showEarnings !== false;
  settingsSavedInSession = false;
  if (document.getElementById('setThemeBase')) document.getElementById('setThemeBase').value = s.themeBase || document.body.dataset.theme || 'midnight';
  if (document.getElementById('setUiDensity')) document.getElementById('setUiDensity').value = s.uiDensity || 'comfortable';
  if (document.getElementById('setAccentColor')) document.getElementById('setAccentColor').value = s.accentColor || '#2ea043';
  if (document.getElementById('setWallpaper')) document.getElementById('setWallpaper').value = s.wallpaper || 'midnight-water';
  if (document.getElementById('setWallpaperBlur')) {
    const bVal = s.wallpaperBlur ?? 14;
    document.getElementById('setWallpaperBlur').value = bVal;
    const lblB = document.getElementById('lblWpBlur');
    if (lblB) lblB.textContent = bVal;
  }
  if (document.getElementById('setWallpaperDim')) {
    const dVal = s.wallpaperDim ?? 38;
    document.getElementById('setWallpaperDim').value = dVal;
    const lblD = document.getElementById('lblWpDim');
    if (lblD) lblD.textContent = dVal;
  }
  highlightAccentSwatch(s.accentColor || '#2ea043');
  highlightPresetCard(s.workflowPreset || 'freelancer');
  draftWorkspaces = JSON.parse(JSON.stringify(s.workspaces || [{ id: 'default', name: 'Work', preset: 'freelancer' }]));
  renderWorkspacesEditor();
  if (typeof populatePlanAndFxSettings === 'function') populatePlanAndFxSettings(s);
  if (typeof loadBackupConfigUI === 'function') loadBackupConfigUI();
  document.getElementById('settingsModal').showModal();
}

async function saveSettings() {
  const dailyHours = parseFloat(document.getElementById('setDailyTarget').value);
  const dailyTargetMins = !isNaN(dailyHours) && dailyHours >= 0 ? Math.round(dailyHours * 60) : 120;
  const dailyMoneyTarget = parseFloat(document.getElementById('setDailyMoneyTarget').value);
  const streakMinMins = parseInt(document.getElementById('setStreakMinMins').value, 10);
  const planMonthlyUsd = parseFloat(document.getElementById('setPlanMonthlyUsd')?.value);
  const planDailyHours = parseFloat(document.getElementById('setPlanDailyHours')?.value);
  const usdToEgp = parseFloat(document.getElementById('setUsdToEgp')?.value);

  const data = await mutate('POST', '/api/settings', {
    goalMode: document.getElementById('setGoalMode').value || 'money',
    dailyMoneyTarget: !isNaN(dailyMoneyTarget) && dailyMoneyTarget >= 0 ? dailyMoneyTarget : 50,
    dailyTargetMins,
    planMonthlyUsd: !isNaN(planMonthlyUsd) && planMonthlyUsd >= 50 ? planMonthlyUsd : 1000,
    planDailyMins: !isNaN(planDailyHours) && planDailyHours >= 0.5 ? Math.round(planDailyHours * 60) : 120,
    displayCurrency: document.getElementById('setDisplayCurrency')?.value || 'usd',
    secondaryCurrency: document.getElementById('setSecondaryCurrency')?.value || 'EGP',
    fxMode: document.getElementById('setFxMode')?.value || 'session',
    usdToEgp: !isNaN(usdToEgp) && usdToEgp > 0 ? usdToEgp : 50,
    showReporting: document.getElementById('setShowReporting') ? Boolean(document.getElementById('setShowReporting').checked) : true,
    streakMinMins: !isNaN(streakMinMins) && streakMinMins >= 1 ? streakMinMins : 120,
    timerSide: document.getElementById('setTimerSide').value || 'right',
    forceMobileLayout: Boolean(document.getElementById('setForceMobile')?.checked),
    showTimeline: Boolean(document.getElementById('setShowTimeline')?.checked),
    showHeatmap: Boolean(document.getElementById('setShowHeatmap')?.checked),
    showStatsBar: Boolean(document.getElementById('setShowStatsBar')?.checked),
    showQuickTasks: Boolean(document.getElementById('setShowQuickTasks')?.checked),
    showPomodoro: Boolean(document.getElementById('setShowPomodoro')?.checked),
    showGoalBar: Boolean(document.getElementById('setShowGoalBar')?.checked),
    pomoWork: parseInt(document.getElementById('setPomoWork').value, 10) || 40,
    pomoRest: parseInt(document.getElementById('setPomoRest').value, 10) || 10,
    pomoAutoCycle: Boolean(document.getElementById('setPomoAutoCycle')?.checked),
    pomoSound: document.getElementById('setPomoSound') ? Boolean(document.getElementById('setPomoSound').checked) : true,
    weekStartDay: parseInt(document.getElementById('setWeekStartDay')?.value ?? '6', 10),
    reportingLabel: (document.getElementById('setReportingLabel')?.value || 'Reported').trim(),
    idlePromptMins: Math.max(0, parseInt(document.getElementById('setIdlePromptMins')?.value ?? '25', 10) || 0),
    customPresets: draftCustomPresets,
    showEarnings: document.getElementById('setShowEarnings') ? Boolean(document.getElementById('setShowEarnings').checked) : true,
    workflowPreset: currentDraftPreset || 'custom',
    themeBase: document.getElementById('setThemeBase')?.value || 'midnight',
    uiDensity: document.getElementById('setUiDensity')?.value || 'comfortable',
    accentColor: document.getElementById('setAccentColor')?.value || '#2ea043',
    wallpaper: document.getElementById('setWallpaper')?.value || 'midnight-water',
    wallpaperBlur: parseInt(document.getElementById('setWallpaperBlur')?.value ?? '14', 10),
    wallpaperDim: parseInt(document.getElementById('setWallpaperDim')?.value ?? '38', 10),
    workspaces: draftWorkspaces
  });
  settingsSavedInSession = true;
  _safeStorageSet('localStorage', 'trackerTheme', data?.settings?.themeBase || 'midnight');
  document.getElementById('settingsModal').close();
  applyServerState(data, false);
}

function openManualModal() {
  if (isPrivacyMode) return;
  const now = Date.now();
  const defaultMins = 30;
  document.getElementById('manDate').value = toDateInputValue(now);
  document.getElementById('manMins').value = defaultMins;
  document.getElementById('manEndTime').value = toTimeInputValue(now);
  document.getElementById('manStartTime').value = toTimeInputValue(now - defaultMins * 60000);
  document.getElementById('manualModal').showModal();
  document.getElementById('manName').focus();
}

function buildTimestampsFromModal(dateVal, startTimeVal, durationMs) {
  const now = new Date();
  let y = now.getFullYear();
  let m = now.getMonth() + 1;
  let d = now.getDate();
  if (dateVal) {
    [y, m, d] = dateVal.split('-').map(Number);
  }
  const startMins = parseHHMM(startTimeVal);
  if (startMins !== null) {
    const startH = Math.floor(startMins / 60);
    const startM = startMins % 60;
    const startTime = new Date(y, m - 1, d, startH, startM, 0).getTime();
    return { startTime, endTime: startTime + durationMs };
  }
  const endTime = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), 0).getTime();
  return { startTime: endTime - durationMs, endTime };
}

async function saveManual() {
  const mins = parseInt(document.getElementById('manMins').value, 10) || 0;
  if (mins <= 0) return;
  const duration = mins * 60000;
  const dateVal = document.getElementById('manDate').value;
  const startTimeVal = document.getElementById('manStartTime').value;
  const { startTime, endTime } = buildTimestampsFromModal(dateVal, startTimeVal, duration);

  const taskName = document.getElementById('manName').value.trim() || 'Manual Task';
  const rate = Math.max(0, parseFloat(document.getElementById('manRate').value) || 0);
  const notes = document.getElementById('manNotes').value.trim();

  const { projName } = parseTaskString(taskName);
  expandedProjects.add('unrep_proj_' + projName);
  expandedProjects.add('unrep_task_' + taskName);
  saveExpandedState();

  const data = await mutate('POST', '/api/logs/manual', {
    taskName,
    startTime,
    endTime,
    duration,
    notes,
    rate,
    reported: false
  });

  document.getElementById('manualModal').close();
  document.getElementById('manMins').value = '';
  document.getElementById('manName').value = '';
  document.getElementById('manRate').value = '';
  document.getElementById('manNotes').value = '';
  applyServerState(data, false);
}

function openEdit(id) {
  if (isPrivacyMode) return;
  const log = lastData?.logs?.find(l => l.id === id);
  if (!log) return;
  const lockBanner = document.getElementById('editReportedLockBanner');
  if (lockBanner) lockBanner.style.display = log.reported ? 'block' : 'none';
  const totalMins = Math.max(1, Math.round(log.duration / 60000));
  document.getElementById('editId').value = id;
  document.getElementById('editName').value = log.taskName;
  document.getElementById('editMins').value = totalMins;
  document.getElementById('editDate').value = toDateInputValue(log.startTime);
  document.getElementById('editStartTime').value = toTimeInputValue(log.startTime);
  document.getElementById('editEndTime').value = toTimeInputValue(log.endTime);
  document.getElementById('editRate').value = log.rate > 0 ? log.rate : '';
  document.getElementById('editNotes').value = log.notes || '';
  document.getElementById('editReported').checked = Boolean(log.reported);

  const splitDetails = document.getElementById('splitSessionDetails');
  if (splitDetails) splitDetails.open = false;
  document.getElementById('splitMins').value = Math.max(1, Math.floor(totalMins / 2));
  document.getElementById('splitTaskName').value = '';

  document.getElementById('editModal').showModal();
}

async function splitCurrentSession() {
  const id = parseInt(document.getElementById('editId').value, 10);
  const splitMins = parseInt(document.getElementById('splitMins').value, 10) || 0;
  const newTaskName = document.getElementById('splitTaskName').value.trim() || 'Split Task';

  if (splitMins <= 0) return;

  try {
    const data = await mutate('POST', `/api/logs/${id}/split`, {
      splitMs: splitMins * 60000,
      newTaskName
    });
    const { projName } = parseTaskString(newTaskName);
    expandedProjects.add('unrep_proj_' + projName);
    expandedProjects.add('unrep_task_' + newTaskName);
    saveExpandedState();

    document.getElementById('editModal').close();
    applyServerState(data, false);
    showUndoToast(`Split ${splitMins}m into "${maskText(newTaskName)}"`, null);
  } catch (err) {
    alert(err.message || 'Could not split session');
  }
}

async function saveEdit() {
  const id = parseInt(document.getElementById('editId').value, 10);
  const log = lastData?.logs?.find(l => l.id === id);
  if (!log) return;

  const mins = Math.max(1, parseInt(document.getElementById('editMins').value, 10) || 1);
  const duration = mins * 60000;
  const dateVal = document.getElementById('editDate').value;
  const startTimeVal = document.getElementById('editStartTime').value;
  const { startTime, endTime } = buildTimestampsFromModal(dateVal, startTimeVal, duration);

  const data = await mutate('PUT', `/api/logs/${id}`, {
    taskName: document.getElementById('editName').value.trim() || 'Task',
    duration,
    startTime,
    endTime,
    rate: Math.max(0, parseFloat(document.getElementById('editRate').value) || 0),
    notes: document.getElementById('editNotes').value.trim(),
    reported: document.getElementById('editReported').checked
  });

  document.getElementById('editModal').close();
  applyServerState(data, false);
}

function exportCSV() {
  const search = encodeURIComponent(document.getElementById('searchInput')?.value || '');
  const filter = encodeURIComponent(document.getElementById('filterSelect')?.value || 'all');
  const wsList = lastData?.settings?.workspaces || [];
  const wsParam = wsList.length > 1
    ? `&workspace=${encodeURIComponent(lastData?.settings?.activeWorkspace || 'default')}`
    : '';
  location.href = `/api/export.csv?search=${search}&filter=${filter}${wsParam}`;
}

function switchSettingsTab(tabName) {
  document.querySelectorAll('.settings-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.settings-pane').forEach(pane => {
    pane.classList.toggle('active', pane.id === `settingsPane-${tabName}`);
  });
  if (tabName === 'backup') loadBackupConfigUI();
}

function setBackupStatus(msg, isError = false) {
  const el = document.getElementById('backupStatusMsg');
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('error', Boolean(isError));
}

let _latestStoragePaths = { db: '', backup: '' };

function _formatBytesShort(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function copyStoragePath(kind) {
  const val = kind === 'db' ? _latestStoragePaths.db : _latestStoragePaths.backup;
  if (!val) return;
  try {
    await navigator.clipboard.writeText(val);
    setBackupStatus(`Copied path: ${val}`);
  } catch (e) {
    setBackupStatus(val);
  }
}

function renderSavedSnapshotsList(snapshots) {
  const wrap = document.getElementById('savedSnapshotsWrap');
  const listEl = document.getElementById('savedSnapshotsList');
  if (!wrap || !listEl) return;
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    wrap.style.display = 'none';
    listEl.innerHTML = '';
    return;
  }
  wrap.style.display = 'block';
  listEl.innerHTML = snapshots.map(s => {
    const dt = s.mtimeMs ? new Date(s.mtimeMs).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const encTag = s.encrypted ? 'AES-256' : 'Plain';
    const safeAttr = escapeHtml(s.name);
    return `<div class="snapshot-item-row">
      <div class="snapshot-item-meta">
        <span class="snapshot-item-name" title="${safeAttr}">${safeAttr}</span>
        <span class="snapshot-item-sub">${escapeHtml(dt)} · ${_formatBytesShort(s.sizeBytes)} · ${encTag}</span>
      </div>
      <div class="snapshot-item-actions">
        <button type="button" class="btn btn-secondary snapshot-mini-btn" onclick="downloadLocalSnapshot('${safeAttr}')">Download</button>
        <button type="button" class="btn btn-pause snapshot-mini-btn" onclick="restoreLocalSnapshot('${safeAttr}', ${Boolean(s.encrypted)})">Restore</button>
      </div>
    </div>`;
  }).join('');
}

function downloadLocalSnapshot(name) {
  if (!name) return;
  location.href = `/api/backup/file/${encodeURIComponent(name)}`;
}

async function restoreLocalSnapshot(name, isEncrypted) {
  if (!name) return;
  if (!confirm(`Restore database from "${name}"? A pre-restore safety snapshot of your current logs will be saved automatically first.`)) {
    return;
  }
  let password = '';
  if (isEncrypted) {
    const entered = prompt(`Enter decryption password for "${name}" (leave blank to try saved Auto-Encryption password):`, '');
    if (entered === null) return;
    password = entered;
  }
  setBackupStatus(`Restoring ${name}...`);
  try {
    const resp = await fetch('/api/backup/restore-local', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, password })
    });
    const data = await resp.json();
    if (!resp.ok) {
      return setBackupStatus(data.error || 'Snapshot restore failed.', true);
    }
    document.getElementById('settingsModal')?.close();
    applyServerState(data, false);
    showUndoToast(`Restored snapshot ${name}`, null);
  } catch (e) {
    setBackupStatus('Failed to restore snapshot.', true);
  }
}

async function clearAutoEncryptionPassword() {
  try {
    const resp = await fetch('/api/backup/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clearPassword: true })
    });
    const res = await resp.json();
    if (!resp.ok) return setBackupStatus(res.error || 'Failed to update encryption setting.', true);
    setBackupStatus('Auto-encryption disabled. Future daily snapshots will save as plain JSON.');
    loadBackupConfigUI();
  } catch (e) {
    setBackupStatus('Failed to reach server.', true);
  }
}

async function loadBackupConfigUI() {
  try {
    const res = await fetch('/api/backup/config').then(r => r.json());
    const dirEl = document.getElementById('cfgBackupDir');
    const badge = document.getElementById('autoEncryptBadge');
    const safetyBadge = document.getElementById('storageSafetyBadge');
    const dbPathEl = document.getElementById('activeDbPathText');
    const bkpPathEl = document.getElementById('activeBackupPathText');
    const clearBtn = document.getElementById('clearAutoEncBtn');
    const recBox = document.getElementById('recoveryAlertBox');

    _latestStoragePaths.db = res.dbFile || '';
    _latestStoragePaths.backup = res.backupDir || '';

    if (dbPathEl) {
      dbPathEl.textContent = res.dbFile || './db.json';
      dbPathEl.title = res.dbFile || '';
    }
    if (bkpPathEl) {
      bkpPathEl.textContent = res.backupDir || './backups';
      bkpPathEl.title = res.backupDir || '';
    }
    if (safetyBadge) {
      const externalSafe = Boolean(res.protectedOutsideAppDir);
      safetyBadge.textContent = externalSafe ? 'Protected (External)' : (res.portableMode ? 'Portable Folder' : 'App Folder');
      safetyBadge.classList.toggle('encrypted', externalSafe);
    }
    if (recBox) {
      if (res.recoveryInfo && res.recoveryInfo.sourceFile) {
        recBox.style.display = 'block';
        recBox.textContent = `Auto-recovered database from ${res.recoveryInfo.sourceFile} (damaged file preserved as ${res.recoveryInfo.quarantinedFile || 'backup'}).`;
      } else if (res.recoveryInfo && res.recoveryInfo.needsManualRestore) {
        recBox.style.display = 'block';
        recBox.textContent = `Corrupted database quarantined as ${res.recoveryInfo.quarantinedFile}. Restore an encrypted .wtbak snapshot below.`;
      } else {
        recBox.style.display = 'none';
      }
    }
    if (dirEl) {
      dirEl.value = res.customBackupDir || '';
      dirEl.placeholder = res.backupDir || 'Default: ./backups';
    }
    if (badge) {
      badge.textContent = res.autoEncrypt ? 'AES-256 ON' : 'Plain';
      badge.classList.toggle('encrypted', Boolean(res.autoEncrypt));
    }
    if (clearBtn) {
      clearBtn.style.display = (res.autoEncrypt && !(res.managedByEnv && res.managedByEnv.backupPassword)) ? 'inline-flex' : 'none';
    }
    renderSavedSnapshotsList(res.snapshots || []);
  } catch (e) {}
}

async function saveBackupConfig() {
  const dirEl = document.getElementById('cfgBackupDir');
  const pwdEl = document.getElementById('cfgBackupPassword');
  const payload = { backupDir: (dirEl?.value || '').trim() };
  if (pwdEl && pwdEl.value.length > 0) {
    if (pwdEl.value.length < 8) {
      return setBackupStatus('Auto-encryption password must be at least 8 characters.', true);
    }
    payload.backupPassword = pwdEl.value;
  }
  try {
    const resp = await fetch('/api/backup/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const res = await resp.json();
    if (!resp.ok) return setBackupStatus(res.error || 'Failed to save backup config.', true);
    if (pwdEl) pwdEl.value = '';
    setBackupStatus(`Saved. Target: ${res.backupDir} (${res.autoEncrypt ? 'AES-256 Encrypted' : 'Plain JSON'})`);
    loadBackupConfigUI();
  } catch (e) {
    setBackupStatus('Failed to reach server.', true);
  }
}

async function runBackupNow() {
  setBackupStatus('Creating backup...');
  try {
    const resp = await fetch('/api/backup/now', { method: 'POST' });
    const res = await resp.json();
    if (!resp.ok) return setBackupStatus(res.error || 'Backup failed.', true);
    setBackupStatus(`Saved ${res.file} (${res.encrypted ? 'AES-256 Encrypted' : 'Plain JSON'})`);
    loadBackupConfigUI();
  } catch (e) {
    setBackupStatus('Backup failed.', true);
  }
}

async function downloadEncryptedBackup() {
  const pwdEl = document.getElementById('encExportPassword');
  const password = pwdEl ? pwdEl.value : '';
  if (password.length < 8) {
    return setBackupStatus('Enter an encryption password of at least 8 characters.', true);
  }
  setBackupStatus('Encrypting with AES-256-GCM...');
  try {
    const resp = await fetch('/api/backup/encrypted', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      return setBackupStatus(err.error || 'Encryption failed.', true);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `work-tracker-encrypted-${_localDateKey(Date.now())}.wtbak`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    if (pwdEl) pwdEl.value = '';
    setBackupStatus('Encrypted .wtbak backup downloaded.');
  } catch (e) {
    setBackupStatus('Failed to download encrypted backup.', true);
  }
}

function onRestoreFileSelected() {
  const file = document.getElementById('restoreFile')?.files?.[0];
  const wrap = document.getElementById('restorePasswordWrap');
  if (!wrap) return;
  const isEnc = Boolean(file && file.name.toLowerCase().endsWith('.wtbak'));
  wrap.style.display = isEnc ? 'block' : 'none';
  setBackupStatus('');
}

async function handleRestore() {
  const file = document.getElementById('restoreFile')?.files?.[0];
  if (!file) return setBackupStatus('Please select a .wtbak or .json backup file first.', true);
  const reader = new FileReader();
  reader.onload = async e => {
    try {
      const parsed = JSON.parse(e.target.result);
      let body;
      if (parsed && parsed.format === 'wtbak') {
        const pwd = document.getElementById('restorePassword')?.value || '';
        if (!pwd) {
          const wrap = document.getElementById('restorePasswordWrap');
          if (wrap) wrap.style.display = 'block';
          return setBackupStatus('Enter the decryption password for this .wtbak file.', true);
        }
        body = { wtbak: parsed, password: pwd };
      } else if (parsed && Array.isArray(parsed.logs)) {
        body = parsed;
      } else {
        throw new Error('Invalid backup format');
      }
      const resp = await fetch('/api/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await resp.json();
      if (!resp.ok) {
        return setBackupStatus(data.error || 'Restore failed.', true);
      }
      if (document.getElementById('restorePassword')) document.getElementById('restorePassword').value = '';
      if (document.getElementById('restoreFile')) document.getElementById('restoreFile').value = '';
      document.getElementById('settingsModal')?.close();
      applyServerState(data, false);
      showUndoToast('Backup restored successfully', null);
    } catch (err) {
      setBackupStatus(err.message || 'Invalid backup file.', true);
    }
  };
  reader.readAsText(file);
}

fetchState();
connectSSE();

// === PLAN & FX ENGINE START ===
function _localDateKey(ms) {
  const d = new Date(ms || Date.now());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getMonthAverageFx(monthPrefix) {
  const hist = lastData?.fxHistory || {};
  const vals = [];
  Object.entries(hist).forEach(([k, v]) => {
    if (k.startsWith(monthPrefix) && Number(v) > 0) vals.push(Number(v));
  });
  if (vals.length === 0 && Array.isArray(lastData?.logs)) {
    lastData.logs.forEach(l => {
      if (Number(l.fxRate) > 0 && _localDateKey(l.startTime).startsWith(monthPrefix)) {
        vals.push(Number(l.fxRate));
      }
    });
  }
  if (vals.length > 0) {
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  }
  return Number(lastData?.settings?.liveUsdToEgp) || Number(lastData?.settings?.usdToEgp) || 50;
}

function getFxForSession(startTimeMs, sessionFxRate) {
  const s = lastData?.settings || {};
  const mode = s.fxMode || 'session';
  if (mode === 'manual') return Number(s.usdToEgp) || 50;

  const dayKey = _localDateKey(startTimeMs);
  const monthPrefix = dayKey.slice(0, 7);
  if (mode === 'month_avg') return getMonthAverageFx(monthPrefix);

  // 'session': exact historical rate locked on that session's day
  if (Number(sessionFxRate) > 0) return Number(sessionFxRate);
  if (Number(lastData?.fxHistory?.[dayKey]) > 0) return Number(lastData.fxHistory[dayKey]);
  return getMonthAverageFx(monthPrefix);
}

function getSecondaryCurrencyCode() {
  return String(lastData?.settings?.secondaryCurrency || 'EGP').toUpperCase();
}

function formatDualMoney(usdVal, localVal, compact = false) {
  const rawMode = lastData?.settings?.displayCurrency || 'usd';
  const mode = rawMode === 'egp_usd' ? 'dual' : (rawMode === 'egp' ? 'local' : rawMode);
  const code = getSecondaryCurrencyCode();
  const localFmt = (code === 'EUR' || code === 'GBP' || code === 'CAD' || code === 'AUD' || code === 'CHF')
    ? localVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : Math.round(localVal).toLocaleString();
  if (mode === 'usd') return `$${usdVal.toFixed(2)}`;
  if (mode === 'local') return `${localFmt} ${code}`;
  return compact
    ? `${localFmt} ${code} ($${usdVal.toFixed(0)})`
    : `${localFmt} ${code} ($${usdVal.toFixed(2)})`;
}

function updateCurrencyLabels() {
  const s = lastData?.settings || {};
  const code = (document.getElementById('setSecondaryCurrency')?.value || s.secondaryCurrency || 'EGP').toUpperCase();
  const lbl = document.getElementById('lblUsdToEgp');
  if (lbl) {
    const live = Number(s.liveUsdToEgp) || Number(s.usdToEgp) || 50;
    const mAvg = getMonthAverageFx(_localDateKey(Date.now()).slice(0, 7));
    lbl.textContent = `Fallback / Manual Rate (Live: ${live.toFixed(2)} · Avg: ${mAvg.toFixed(2)} ${code}/USD)`;
  }
}

function populatePlanAndFxSettings(s) {
  const elMon = document.getElementById('setPlanMonthlyUsd');
  const elHrs = document.getElementById('setPlanDailyHours');
  const elCur = document.getElementById('setDisplayCurrency');
  const elSec = document.getElementById('setSecondaryCurrency');
  const elFxM = document.getElementById('setFxMode');
  const elUsd = document.getElementById('setUsdToEgp');

  const normMode = s.displayCurrency === 'egp_usd' ? 'dual' : (s.displayCurrency === 'egp' ? 'local' : (s.displayCurrency || 'usd'));
  if (elMon) elMon.value = s.planMonthlyUsd ?? 1000;
  if (elHrs) elHrs.value = (((s.planDailyMins ?? 120) / 60).toFixed(2)).replace(/\.?0+$/, '');
  if (elCur) elCur.value = normMode;
  if (elSec) elSec.value = (s.secondaryCurrency || 'EGP').toUpperCase();
  if (elFxM) elFxM.value = s.fxMode || 'session';
  if (elUsd) elUsd.value = s.usdToEgp ?? 50;
  updateCurrencyLabels();
}

async function refreshLiveFxFromUI() {
  const btn = document.getElementById('btnFetchLiveFx');
  const code = (document.getElementById('setSecondaryCurrency')?.value || getSecondaryCurrencyCode()).toUpperCase();
  if (btn) btn.textContent = 'Fetching...';
  try {
    const res = await fetch('/api/fx-refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currency: code })
    }).then(r => r.json());
    if (res && res.state) {
      lastData = res.state;
      populatePlanAndFxSettings(lastData.settings || {});
      if (res.liveRate) {
        const elUsd = document.getElementById('setUsdToEgp');
        if (elUsd) elUsd.value = res.liveRate;
      }
      render(lastData, false);
    }
    if (btn) btn.textContent = res?.liveRate ? `${res.liveRate} ${code}` : 'Offline';
  } catch (e) {
    if (btn) btn.textContent = 'Error';
  }
  setTimeout(() => { if (btn) btn.textContent = 'Fetch Live'; }, 2500);
}

function updateCurrencyAndPlanUI(active, allLogs, todayMs, unreportedMs) {
  const s = lastData?.settings || {};
  const todayDate = new Date();
  let todayUsd = 0, todayEgp = 0, unrepUsd = 0, unrepEgp = 0;
  const parkedVirtual = (lastData?.parked || []).map(p => ({
    startTime: p.originalStartTime || p.parkedAt || Date.now(),
    endTime: p.parkedAt || Date.now(),
    duration: p.elapsedMs || 0,
    rate: Number(p.rate) || 0,
    fxRate: p.fxRate,
    reported: false
  }));
  allLogs = [...(allLogs || []), ...parkedVirtual];

  (allLogs || []).forEach(log => {
    const r = Number(log.rate) || 0;
    const fx = getFxForSession(log.startTime, log.fxRate);
    const tOv = getOverlapMsForDay(log.startTime, log.endTime, log.duration, todayDate);
    if (tOv > 0) {
      const u = (tOv / 3600000) * r;
      todayUsd += u;
      todayEgp += u * fx;
    }
    if (!log.reported) {
      const uAll = (log.duration / 3600000) * r;
      unrepUsd += uAll;
      unrepEgp += uAll * fx;
    }
  });

  if (active && active.startTime) {
    const now = Date.now();
    const liveEl = getElapsedMs(active, now);
    const effStart = active.originalStartTime || active.startTime;
    const ar = Number(active.rate) || 0;
    const afx = getFxForSession(effStart, active.fxRate);
    const tOv = getOverlapMsForDay(effStart, now, liveEl, todayDate);
    if (tOv > 0) {
      const u = (tOv / 3600000) * ar;
      todayUsd += u;
      todayEgp += u * afx;
    }
    const uLive = (liveEl / 3600000) * ar;
    unrepUsd += uLive;
    unrepEgp += uLive * afx;
  }

  const goalMode = s.goalMode || 'money';
  const todayEl = document.getElementById('todayLoggedStr');
  if (todayEl && goalMode === 'money' && todayUsd > 0) {
    todayEl.textContent = `${formatDualMoney(todayUsd, todayEgp, true)} · ${formatTextDuration(todayMs)}`;
  }
  const unrepEl = document.getElementById('unrepLoggedStr');
  if (unrepEl && goalMode === 'money' && unrepUsd > 0) {
    unrepEl.textContent = `${formatDualMoney(unrepUsd, unrepEgp, true)} · ${formatTextDuration(unreportedMs)}`;
  }

  const moneyTargetUsd = Number(s.dailyMoneyTarget ?? 50);
  const textEl = document.getElementById('targetBarText');
  if (textEl && goalMode === 'money' && moneyTargetUsd > 0) {
    const curFx = getFxForSession(Date.now(), null);
    textEl.textContent = `Daily Goal (${formatDualMoney(todayUsd, todayEgp, true)} / ${formatDualMoney(moneyTargetUsd, moneyTargetUsd * curFx, true)})`;
  }

  // Render Sun->Thu Plan Strip Card
  const card = document.getElementById('millionPlanCard');
  if (!card) return;
  if (s.showGoalBar === false) {
    card.style.display = 'none';
    return;
  }

  const planMonthlyUsd = Number(s.planMonthlyUsd) > 0 ? Number(s.planMonthlyUsd) : 1000;
  const planDailyMins = Number(s.planDailyMins) > 0 ? Number(s.planDailyMins) : 120;
  const workdaysPerWk = Number(s.planWorkdaysPerWeek) > 0 ? Number(s.planWorkdaysPerWeek) : 5;
  const weeklyGoalMs = planDailyMins * workdaysPerWk * 60000;

  const nowDt = new Date();
  const todayStart = new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate());
  const sunStart = new Date(todayStart);
  sunStart.setDate(todayStart.getDate() - todayStart.getDay());
  const monthStart = new Date(nowDt.getFullYear(), nowDt.getMonth(), 1).getTime();

  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayMs = [0, 0, 0, 0, 0, 0, 0];
  let weekUsd = 0, weekEgp = 0, monthUsd = 0, monthEgp = 0;

  // Month totals using historical/month_avg FX per session
  (allLogs || []).forEach(l => {
    if ((l.endTime || 0) >= monthStart) {
      const mStart = Math.max(monthStart, Number(l.startTime) || 0);
      const mEnd = Number(l.endTime) || (mStart + l.duration);
      const ratio = mEnd > l.startTime ? Math.min(1, l.duration / Math.max(1, mEnd - l.startTime)) : 1;
      const mDur = Math.max(0, Math.round((mEnd - mStart) * ratio));
      const r = Number(l.rate) > 0 ? Number(l.rate) : 25;
      const u = (mDur / 3600000) * r;
      const fx = getFxForSession(mStart, l.fxRate);
      monthUsd += u;
      monthEgp += u * fx;
    }
  });

  for (let i = 0; i < 7; i++) {
    const d = new Date(sunStart);
    d.setDate(sunStart.getDate() + i);
    (allLogs || []).forEach(l => {
      const ov = getOverlapMsForDay(l.startTime, l.endTime, l.duration, d);
      if (ov > 0) {
        dayMs[i] += ov;
        const r = Number(l.rate) > 0 ? Number(l.rate) : 25;
        const u = (ov / 3600000) * r;
        const fx = getFxForSession(d.getTime(), l.fxRate);
        weekUsd += u;
        weekEgp += u * fx;
      }
    });
    if (active && active.startTime) {
      const liveMs = getElapsedMs(active, Date.now());
      const effStart = active.originalStartTime || active.startTime;
      const ov = getOverlapMsForDay(effStart, Date.now(), liveMs, d);
      if (ov > 0) {
        dayMs[i] += ov;
        const ar = Number(active.rate) > 0 ? Number(active.rate) : 25;
        const u = (ov / 3600000) * ar;
        const fx = getFxForSession(d.getTime(), active.fxRate);
        weekUsd += u;
        weekEgp += u * fx;
        if (d.getTime() >= monthStart) {
          monthUsd += u;
          monthEgp += u * fx;
        }
      }
    }
  }

  const todayIdx = todayStart.getDay();
  const dailyHrLabel = (planDailyMins / 60).toFixed(1).replace(/\.0$/, '') + 'h';
  const pillsHtml = [];

  for (let i = 0; i < 5; i++) {
    const mins = Math.floor(dayMs[i] / 60000);
    const isTodayCol = i === todayIdx;
    let cls = 'mp-upcoming';
    let sub = dailyHrLabel;
    if (mins >= planDailyMins) {
      cls = 'mp-done';
      sub = '✓';
    } else if (i < todayIdx) {
      cls = mins > 0 ? 'mp-partial' : 'mp-missed';
      sub = mins > 0 ? `${mins}m` : '✗';
    } else if (isTodayCol) {
      cls = mins > 0 ? 'mp-partial mp-today' : 'mp-today';
      sub = `${mins}m`;
    }
    pillsHtml.push(
      `<div class="mp-day-pill ${cls}" title="${names[i]}: ${formatTextDuration(dayMs[i])} (${mins}/${planDailyMins}m)">` +
      `<span class="mp-dname">${names[i]}</span><span class="mp-dval">${sub}</span></div>`
    );
  }

  const bonusMs = dayMs[5] + dayMs[6];
  if (bonusMs >= 60000 || todayIdx >= 5) {
    const bMins = Math.floor(bonusMs / 60000);
    pillsHtml.push(
      `<div class="mp-day-pill ${bMins > 0 ? 'mp-bonus' : 'mp-upcoming'}" title="Fri/Sat Off-Day Bonus">` +
      `<span class="mp-dname">Off</span><span class="mp-dval">${bMins > 0 ? '+' + formatTextDuration(bonusMs) : 'Rest'}</span></div>`
    );
  }

  const totalWeekMs = dayMs.reduce((a, b) => a + b, 0);
  const weekPct = Math.min(100, Math.round((totalWeekMs / Math.max(1, weeklyGoalMs)) * 100));
  const curMonthFx = getMonthAverageFx(_localDateKey(Date.now()).slice(0, 7));
  const planMonthlyEgp = planMonthlyUsd * curMonthFx;
  const monthPct = Math.min(999, Math.round((monthUsd / planMonthlyUsd) * 100));
  const paceCls = monthPct >= 80 ? 'pace-good' : monthPct >= 40 ? 'pace-warn' : 'pace-bad';

  const fxModeTag = (s.fxMode || 'session') === 'month_avg'
    ? `Month Avg ${curMonthFx.toFixed(1)}`
    : (s.fxMode === 'manual' ? `Fixed ${(Number(s.usdToEgp) || 50).toFixed(1)}` : `Live ${(Number(s.liveUsdToEgp) || curMonthFx).toFixed(1)}`);

  card.style.display = 'block';
  card.innerHTML = `
    <div class="mp-top-row">
      <span class="mp-title">🎯 Month: <b>${formatDualMoney(monthUsd, monthEgp, true)}</b> / ${formatDualMoney(planMonthlyUsd, planMonthlyEgp, true)}</span>
      <span class="mp-pace-badge ${paceCls}" title="FX Mode: ${fxModeTag} EGP/$ · Click ⚙️ to edit goal">${monthPct}% · ${fxModeTag}</span>
    </div>
    <div class="mp-days-row">${pillsHtml.join('')}</div>
    <div class="mp-mini-track" title="This Week: ${formatTextDuration(totalWeekMs)} / ${formatTextDuration(weeklyGoalMs)}"><div class="mp-mini-fill ${weekPct >= 100 ? 'goal-met' : ''}" style="width:${weekPct}%"></div></div>
  `;
}
// === PLAN & FX ENGINE END ===


// === Work Tracker v2.1: Presets, Workspaces & Custom Appearance Helpers ===
let draftWorkspaces = [{ id: 'default', name: 'Work', preset: 'freelancer' }];
let currentDraftPreset = 'freelancer';

function hexToRgba(hex, alpha) {
  const clean = String(hex || '#2ea043').replace('#', '');
  if (clean.length !== 6) return `rgba(46, 160, 67, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function darkenHex(hex, factor = 0.84) {
  const clean = String(hex || '#2ea043').replace('#', '');
  if (clean.length !== 6) return '#238636';
  const r = Math.max(0, Math.round(parseInt(clean.slice(0, 2), 16) * factor));
  const g = Math.max(0, Math.round(parseInt(clean.slice(2, 4), 16) * factor));
  const b = Math.max(0, Math.round(parseInt(clean.slice(4, 6), 16) * factor));
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

let settingsSavedInSession = false;

function applyAccentHex(hex) {
  const root = document.documentElement;
  root.style.setProperty('--accent', hex);
  root.style.setProperty('--green-hover', hex);
  root.style.setProperty('--green', darkenHex(hex, 0.84));
  root.style.setProperty('--green-glow', hexToRgba(hex, 0.24));
}

function applyWallpaperPreferences(s) {
  const wp = s?.wallpaper || 'midnight-water';
  const blurPx = Math.max(0, Math.min(32, Number(s?.wallpaperBlur ?? 14)));
  const dimPct = Math.max(5, Math.min(85, Number(s?.wallpaperDim ?? 38)));
  const layer = document.getElementById('appWallpaperLayer');
  const root = document.documentElement;
  root.style.setProperty('--wp-blur', `${blurPx}px`);
  root.style.setProperty('--wp-dim', (dimPct / 100).toFixed(2));

  if (!layer || wp === 'none') {
    document.body.classList.remove('has-wallpaper');
    if (layer) {
      layer.dataset.wp = 'none';
      layer.style.backgroundImage = '';
    }
    return;
  }

  document.body.classList.add('has-wallpaper');
  if (wp === 'custom') {
    layer.dataset.wp = 'custom';
    const rev = s?.wallpaperRev || 0;
    const urlStr = `url("/api/wallpaper?v=${rev}")`;
    if (layer.dataset.loadedUrl !== urlStr) {
      layer.dataset.loadedUrl = urlStr;
      layer.style.backgroundImage = urlStr;
    }
  } else {
    layer.dataset.loadedUrl = '';
    layer.style.backgroundImage = '';
    layer.dataset.wp = wp;
  }
}

async function handleWallpaperUpload(inputEl) {
  const file = inputEl?.files?.[0];
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    showUndoToast('Image too large — choose an image under 10 MB', null);
    inputEl.value = '';
    return;
  }
  const btn = document.getElementById('btnUploadWallpaper');
  const origText = btn ? btn.textContent : 'Upload Image';
  if (btn) btn.textContent = 'Uploading...';
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Read failed'));
      reader.readAsDataURL(file);
    });
    const data = await mutate('POST', '/api/wallpaper', { dataUrl });
    if (data) {
      if (lastData) lastData.settings = data.settings;
      const sel = document.getElementById('setWallpaper');
      if (sel) sel.value = 'custom';
      applyWallpaperPreferences(data.settings);
      showUndoToast('Custom wallpaper applied!', null);
    }
  } catch (err) {
    showUndoToast(err.message || 'Failed to upload wallpaper', null);
  } finally {
    if (btn) btn.textContent = origText;
    inputEl.value = '';
  }
}

document.getElementById('settingsModal')?.addEventListener('close', () => {
  if (!settingsSavedInSession && lastData?.settings) {
    const s = lastData.settings;
    const savedTheme = s.themeBase || 'midnight';
    applyTheme(savedTheme);
    _safeStorageSet('localStorage', 'trackerTheme', savedTheme);
    document.body.classList.toggle('density-compact', s.uiDensity === 'compact');
    if (s.accentColor) applyAccentHex(s.accentColor);
    applyWallpaperPreferences(s);
  }
});

function highlightAccentSwatch(hex) {
  const target = String(hex || '').toLowerCase();
  document.querySelectorAll('.accent-swatch').forEach(btn => {
    const bg = btn.getAttribute('onclick') || '';
    btn.classList.toggle('active', bg.toLowerCase().includes(target));
  });
}

function pickAccentColor(hex) {
  const el = document.getElementById('setAccentColor');
  if (el) el.value = hex;
  highlightAccentSwatch(hex);
  applyAccentHex(hex);
}

function previewAppearanceFromUI() {
  const theme = document.getElementById('setThemeBase')?.value || 'midnight';
  const density = document.getElementById('setUiDensity')?.value || 'comfortable';
  const accent = document.getElementById('setAccentColor')?.value || '#2ea043';
  const wallpaper = document.getElementById('setWallpaper')?.value || 'midnight-water';
  const wallpaperBlur = parseInt(document.getElementById('setWallpaperBlur')?.value ?? '14', 10);
  const wallpaperDim = parseInt(document.getElementById('setWallpaperDim')?.value ?? '38', 10);
  const lblB = document.getElementById('lblWpBlur');
  if (lblB) lblB.textContent = wallpaperBlur;
  const lblD = document.getElementById('lblWpDim');
  if (lblD) lblD.textContent = wallpaperDim;
  applyTheme(theme);
  document.body.classList.toggle('density-compact', density === 'compact');
  applyAccentHex(accent);
  highlightAccentSwatch(accent);
  applyWallpaperPreferences({
    wallpaper,
    wallpaperBlur,
    wallpaperDim,
    wallpaperRev: lastData?.settings?.wallpaperRev || Date.now()
  });
}

function highlightPresetCard(preset) {
  currentDraftPreset = preset || 'custom';
  document.querySelectorAll('.preset-card').forEach(card => {
    card.classList.toggle('active', card.dataset.preset === currentDraftPreset);
  });
}

function applyWorkflowPreset(preset) {
  highlightPresetCard(preset);
  const elEarn = document.getElementById('setShowEarnings');
  const elRep = document.getElementById('setShowReporting');
  const elGoal = document.getElementById('setGoalMode');
  const elPomo = document.getElementById('setShowPomodoro');
  const elLbl = document.getElementById('setReportingLabel');
  if (preset === 'freelancer') {
    if (elEarn) elEarn.checked = true;
    if (elRep) elRep.checked = false;
    if (elGoal) elGoal.value = 'money';
    if (elPomo) elPomo.checked = true;
    if (elLbl) elLbl.value = 'Billed';
  } else if (preset === 'platform') {
    if (elEarn) elEarn.checked = true;
    if (elRep) elRep.checked = true;
    if (elGoal) elGoal.value = 'money';
    if (elPomo) elPomo.checked = true;
    if (elLbl) elLbl.value = 'Reported';
  } else if (preset === 'focus') {
    if (elEarn) elEarn.checked = false;
    if (elRep) elRep.checked = false;
    if (elGoal) elGoal.value = 'hours';
    if (elPomo) elPomo.checked = true;
  }
}

function renderWorkspaceSwitcher(settings) {
  const sel = document.getElementById('workspaceSwitcher');
  if (!sel) return;
  const list = settings?.workspaces || [];
  const active = settings?.activeWorkspace || 'default';
  if (list.length <= 1) {
    sel.style.display = 'none';
    sel.dataset.wsKey = '';
    return;
  }
  sel.style.display = 'inline-block';
  const key = list.map(w => `${w.id}:${w.name}`).join('|');
  if (sel.dataset.wsKey !== key) {
    sel.dataset.wsKey = key;
    sel.innerHTML = list
      .map(w => `<option value="${escapeHtml(w.id)}">${escapeHtml(w.name)}</option>`)
      .join('');
  }
  if (document.activeElement !== sel && sel.value !== active) {
    sel.value = active;
  }
}

async function switchWorkspace(wsId) {
  if (!wsId) return;
  const sel = document.getElementById('workspaceSwitcher');
  if (sel) sel.blur();
  const data = await mutate('POST', '/api/settings', { activeWorkspace: wsId });
  if (data) applyServerState(data, false);
}

function renderWorkspacesEditor() {
  const wrap = document.getElementById('workspacesList');
  if (!wrap) return;
  const active = lastData?.settings?.activeWorkspace || 'default';
  wrap.innerHTML = draftWorkspaces
    .map(w => {
      const canDel = w.id !== 'default';
      return `<span class="ws-chip${w.id === active ? ' active' : ''}">${escapeHtml(w.name)}${
        canDel ? `<button type="button" onclick="removeWorkspaceFromUI('${escapeHtml(w.id)}')" title="Remove workspace (logs move to Work)">&times;</button>` : ''
      }</span>`;
    })
    .join('');
}

async function addWorkspaceFromUI() {
  const inp = document.getElementById('newWorkspaceName');
  const name = (inp?.value || '').trim();
  if (!name) return;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || ('ws-' + Date.now());
  if (draftWorkspaces.some(w => w.id === slug || w.name.toLowerCase() === name.toLowerCase())) return;
  draftWorkspaces.push({ id: slug, name, preset: currentDraftPreset || 'freelancer' });
  if (inp) inp.value = '';
  renderWorkspacesEditor();
  const data = await mutate('POST', '/api/settings', { workspaces: draftWorkspaces });
  if (data) applyServerState(data, false);
}

async function removeWorkspaceFromUI(id) {
  if (id === 'default') return;
  draftWorkspaces = draftWorkspaces.filter(w => w.id !== id);
  renderWorkspacesEditor();
  const nextActive = (lastData?.settings?.activeWorkspace === id) ? 'default' : lastData?.settings?.activeWorkspace;
  const data = await mutate('POST', '/api/settings', { workspaces: draftWorkspaces, activeWorkspace: nextActive });
  if (data) applyServerState(data, false);
}


// === Work Tracker v2.6: Idle Trim, Up Next Queue, Custom Presets, Project Caps & Printable Timesheet ===

// 1. SMART IDLE / AFK TRIM
let lastUserActivityTs = Date.now();
let detectedIdleMins = 0;

function handleUserActivityReturn() {
  const now = Date.now();
  const awayMs = now - lastUserActivityTs;
  const thresholdMins = Number(lastData?.settings?.idlePromptMins ?? 25);
  if (
    thresholdMins > 0 &&
    activeState &&
    !activeState.isPaused &&
    awayMs >= thresholdMins * 60000
  ) {
    const elapsedMins = Math.floor(getElapsedMs(activeState, now) / 60000);
    const awayMins = Math.min(elapsedMins, Math.floor(awayMs / 60000));
    if (awayMins >= thresholdMins && awayMins > 0) {
      detectedIdleMins = awayMins;
      const banner = document.getElementById('idleTrimBanner');
      const txt = document.getElementById('idleTrimText');
      const btn = document.getElementById('idleTrimFullBtn');
      if (banner && txt && btn) {
        const hrs = Math.floor(awayMins / 60);
        const remM = awayMins % 60;
        const label = hrs > 0 ? (remM > 0 ? `${hrs}h ${remM}m` : `${hrs}h`) : `${awayMins}m`;
        txt.textContent = `💤 Away for ${label} — trim idle time?`;
        btn.textContent = `−${label}`;
        banner.style.display = 'flex';
      }
    }
  }
  lastUserActivityTs = now;
}

['pointerdown', 'keydown'].forEach(evt => {
  window.addEventListener(evt, handleUserActivityReturn, { passive: true });
});
let lastMoveTrackTs = 0;
window.addEventListener('mousemove', () => {
  const now = Date.now();
  if (now - lastMoveTrackTs > 15000) {
    lastMoveTrackTs = now;
    handleUserActivityReturn();
  }
}, { passive: true });
window.addEventListener('focus', handleUserActivityReturn);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) handleUserActivityReturn();
});

function dismissIdleTrimBanner() {
  detectedIdleMins = 0;
  const banner = document.getElementById('idleTrimBanner');
  if (banner) banner.style.display = 'none';
}

async function applyDetectedIdleTrim() {
  const mins = detectedIdleMins;
  dismissIdleTrimBanner();
  if (!mins || mins <= 0 || !activeState) return;
  const deltaMs = -Math.round(mins * 60000);
  const data = await mutate('POST', '/api/adjust', { deltaMs, timestamp: Date.now() });
  applyServerState(data, true);
  showUndoToast(`Trimmed ${mins}m of idle time`, async () => {
    const reverted = await mutate('POST', '/api/adjust', { deltaMs: -deltaMs, timestamp: Date.now() });
    applyServerState(reverted, true);
  });
}

// 2. UP NEXT QUICK TASK QUEUE
let isQueueDrawerOpen = false;

function toggleQueueDrawer() {
  isQueueDrawerOpen = !isQueueDrawerOpen;
  const drawer = document.getElementById('upNextDrawer');
  if (drawer) drawer.style.display = isQueueDrawerOpen ? 'block' : 'none';
  if (isQueueDrawerOpen && !isPrivacyMode) {
    document.getElementById('queueTaskInput')?.focus();
  }
}

document.getElementById('queueTaskInput')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    addQueueItemFromUI();
  }
});

function renderUpNextQueue(queueList, hasActive) {
  const listEl = document.getElementById('upNextListContainer');
  const badgeEl = document.getElementById('queueCountBadge');
  const list = Array.isArray(queueList) ? queueList : [];
  if (badgeEl) {
    badgeEl.style.display = list.length > 0 ? 'inline-block' : 'none';
    badgeEl.textContent = String(list.length);
  }
  if (!listEl) return;
  if (list.length === 0) {
    listEl.style.display = 'none';
    listEl.innerHTML = '';
    return;
  }
  listEl.style.display = 'flex';
  const showEarn = lastData?.settings?.showEarnings !== false;
  const playTitle = hasActive ? 'Start this queued task now' : 'Start task';
  const rows = list
    .map(q => {
      const rateTag = showEarn && Number(q.rate) > 0 ? `<span class="upnext-tag">$${Number(q.rate)}/h</span>` : '';
      const dlTag = Number(q.deadlineMins) > 0
        ? `<span class="upnext-tag">⏰ +${Math.round(q.deadlineMins / 60 * 10) / 10}h</span>`
        : '';
      return `
        <div class="upnext-item">
          <div class="upnext-item-left">
            <span class="upnext-name" title="${escapeHtml(maskText(q.taskName))}">${escapeHtml(maskText(q.taskName))}</span>
            ${rateTag}${dlTag}
          </div>
          <div class="parked-actions">
            <button type="button" class="parked-btn resume-btn" onclick="startQueuedTask(${q.id})" title="${playTitle}">▶</button>
            <button type="button" class="parked-btn discard-btn" onclick="removeQueuedTask(${q.id})" title="Remove from Up Next">×</button>
          </div>
        </div>
      `;
    })
    .join('');
  listEl.innerHTML = `<div class="upnext-header"><span>📋 Up Next (${list.length})</span><span>1-click start</span></div>${rows}`;
}

async function addQueueItemFromUI() {
  if (isPrivacyMode) return;
  const nameEl = document.getElementById('queueTaskInput');
  const rateEl = document.getElementById('queueRateInput');
  const dlEl = document.getElementById('queueDeadlineSelect');
  const taskName = (nameEl?.value || '').trim();
  if (!taskName) {
    nameEl?.focus();
    return;
  }
  const rawRate = parseFloat(rateEl?.value);
  const inferred = getMostFrequentProjectRate(taskName);
  const rate = !isNaN(rawRate) && rawRate > 0 ? rawRate : (inferred || 0);
  const deadlineMins = parseInt(dlEl?.value || '0', 10) || 0;
  const data = await mutate('POST', '/api/queue', { taskName, rate, deadlineMins });
  if (nameEl) nameEl.value = '';
  if (rateEl) rateEl.value = '';
  if (dlEl) dlEl.value = '0';
  applyServerState(data, true);
}

async function removeQueuedTask(id) {
  const data = await mutate('DELETE', `/api/queue/${id}`);
  applyServerState(data, true);
}

async function startQueuedTask(id) {
  const data = await mutate('POST', `/api/queue/${id}/start`, {
    timestamp: Date.now(),
    holdCurrent: Boolean(activeState && activeState.isPaused)
  });
  applyServerState(data, false);
}

// 3. SAVED NAMED CUSTOM PRESETS
let draftCustomPresets = [];

function renderCustomPresetsEditor() {
  const wrap = document.getElementById('customPresetsList');
  if (!wrap) return;
  if (!Array.isArray(draftCustomPresets) || draftCustomPresets.length === 0) {
    wrap.innerHTML = '';
    return;
  }
  wrap.innerHTML = draftCustomPresets
    .map(cp => {
      const isAct = currentDraftPreset === cp.id;
      return `<span class="custom-preset-chip${isAct ? ' active' : ''}" onclick="applyCustomPreset('${escapeHtml(cp.id)}')" title="Apply saved preset">${escapeHtml(cp.name)}<button type="button" class="custom-preset-del" onclick="deleteCustomPreset(event, '${escapeHtml(cp.id)}')" title="Delete preset">×</button></span>`;
    })
    .join('');
}

async function saveCustomPresetFromUI() {
  const inp = document.getElementById('newCustomPresetName');
  const name = (inp?.value || '').trim();
  if (!name) {
    inp?.focus();
    return;
  }
  const id = 'cp_' + Date.now();
  const snap = {
    id,
    name,
    showEarnings: Boolean(document.getElementById('setShowEarnings')?.checked),
    showReporting: Boolean(document.getElementById('setShowReporting')?.checked),
    showStatsBar: Boolean(document.getElementById('setShowStatsBar')?.checked),
    showQuickTasks: Boolean(document.getElementById('setShowQuickTasks')?.checked),
    showPomodoro: Boolean(document.getElementById('setShowPomodoro')?.checked),
    showGoalBar: Boolean(document.getElementById('setShowGoalBar')?.checked),
    showTimeline: Boolean(document.getElementById('setShowTimeline')?.checked),
    showHeatmap: Boolean(document.getElementById('setShowHeatmap')?.checked),
    reportingLabel: (document.getElementById('setReportingLabel')?.value || 'Reported').trim(),
    goalMode: document.getElementById('setGoalMode')?.value || 'money',
    themeBase: document.getElementById('setThemeBase')?.value || 'midnight',
    uiDensity: document.getElementById('setUiDensity')?.value || 'comfortable',
    accentColor: document.getElementById('setAccentColor')?.value || '#2ea043',
    wallpaper: document.getElementById('setWallpaper')?.value || 'midnight-water',
    wallpaperBlur: parseInt(document.getElementById('setWallpaperBlur')?.value ?? '14', 10),
    wallpaperDim: parseInt(document.getElementById('setWallpaperDim')?.value ?? '38', 10)
  };
  draftCustomPresets = [...draftCustomPresets.filter(x => x.name.toLowerCase() !== name.toLowerCase()), snap];
  currentDraftPreset = id;
  if (inp) inp.value = '';
  highlightPresetCard(id);
  renderCustomPresetsEditor();
  const data = await mutate('POST', '/api/settings', { customPresets: draftCustomPresets, workflowPreset: id });
  if (data && lastData) lastData.settings = data.settings;
  showUndoToast(`Saved preset "${name}"`, null);
}

function applyCustomPreset(id) {
  const cp = draftCustomPresets.find(x => x.id === id);
  if (!cp) return;
  highlightPresetCard(id);
  renderCustomPresetsEditor();
  const setChk = (eid, val) => { const el = document.getElementById(eid); if (el && typeof val === 'boolean') el.checked = val; };
  const setVal = (eid, val) => { const el = document.getElementById(eid); if (el && val !== undefined) el.value = val; };
  setChk('setShowEarnings', cp.showEarnings);
  setChk('setShowReporting', cp.showReporting);
  setChk('setShowStatsBar', cp.showStatsBar);
  setChk('setShowQuickTasks', cp.showQuickTasks);
  setChk('setShowPomodoro', cp.showPomodoro);
  setChk('setShowGoalBar', cp.showGoalBar);
  setChk('setShowTimeline', cp.showTimeline);
  setChk('setShowHeatmap', cp.showHeatmap);
  setVal('setReportingLabel', cp.reportingLabel);
  setVal('setGoalMode', cp.goalMode);
  setVal('setThemeBase', cp.themeBase);
  setVal('setUiDensity', cp.uiDensity);
  setVal('setAccentColor', cp.accentColor);
  setVal('setWallpaper', cp.wallpaper);
  setVal('setWallpaperBlur', cp.wallpaperBlur);
  setVal('setWallpaperDim', cp.wallpaperDim);
  previewAppearanceFromUI();
}

async function deleteCustomPreset(ev, id) {
  if (ev) ev.stopPropagation();
  draftCustomPresets = draftCustomPresets.filter(x => x.id !== id);
  if (currentDraftPreset === id) currentDraftPreset = 'custom';
  highlightPresetCard(currentDraftPreset);
  renderCustomPresetsEditor();
  const data = await mutate('POST', '/api/settings', { customPresets: draftCustomPresets, workflowPreset: currentDraftPreset });
  if (data && lastData) lastData.settings = data.settings;
}

// 4. PER-PROJECT HOUR & BUDGET CAPS
function getProjectBudgetEntry(projName) {
  const map = lastData?.settings?.projectBudgets || {};
  const ws = lastData?.settings?.activeWorkspace || 'default';
  return map[`${ws}::${projName}`] || map[projName] || null;
}

function computeProjectTotalsInWorkspace(projName) {
  let ms = 0;
  let usd = 0;
  (lastData?.logs || []).forEach(l => {
    const { projName: lp } = parseTaskString(l.taskName);
    if (lp === projName) {
      ms += l.duration || 0;
      usd += ((l.duration || 0) / 3600000) * (Number(l.rate) || 0);
    }
  });
  (lastData?.parked || []).forEach(p => {
    const { projName: pp } = parseTaskString(p.taskName);
    if (pp === projName) {
      ms += p.elapsedMs || 0;
      usd += ((p.elapsedMs || 0) / 3600000) * (Number(p.rate) || 0);
    }
  });
  if (activeState) {
    const { projName: ap } = parseTaskString(activeState.taskName);
    if (ap === projName) {
      const el = getElapsedMs(activeState, Date.now());
      ms += el;
      usd += (el / 3600000) * (Number(activeState.rate) || 0);
    }
  }
  return { ms, usd };
}

function buildProjectCapBadgeHtml(projName) {
  const cap = getProjectBudgetEntry(projName);
  if (!cap) return '';
  const { ms, usd } = computeProjectTotalsInWorkspace(projName);
  const showEarn = lastData?.settings?.showEarnings !== false;
  let pct = 0;
  let label = '';
  if (Number(cap.hours) > 0) {
    const usedHrs = ms / 3600000;
    pct = Math.round((usedHrs / cap.hours) * 100);
    label = `${usedHrs.toFixed(1).replace(/\.0$/, '')}/${cap.hours}h`;
  } else if (showEarn && Number(cap.usd) > 0) {
    pct = Math.round((usd / cap.usd) * 100);
    label = `$${Math.round(usd)}/$${cap.usd}`;
  } else {
    return '';
  }
  const stateCls = pct >= 100 ? ' cap-over' : (pct >= 80 ? ' cap-warn' : '');
  const barW = Math.min(100, Math.max(0, pct));
  return `<span class="project-cap-pill${stateCls}" title="Project cap usage: ${pct}%"><span>${escapeHtml(label)}</span><span class="project-cap-track"><span class="project-cap-fill" style="width:${barW}%"></span></span></span>`;
}

function openProjectBudgetModal(projName) {
  const cap = getProjectBudgetEntry(projName);
  document.getElementById('budgetProjName').value = projName;
  document.getElementById('budgetModalTitle').textContent = `Target / Cap — "${projName}"`;
  document.getElementById('budgetHoursInput').value = cap?.hours > 0 ? cap.hours : '';
  document.getElementById('budgetUsdInput').value = cap?.usd > 0 ? cap.usd : '';
  document.getElementById('budgetModal').showModal();
}

async function saveProjectBudget() {
  const projName = document.getElementById('budgetProjName').value;
  if (!projName) return;
  const hrs = Math.max(0, parseFloat(document.getElementById('budgetHoursInput').value) || 0);
  const usd = Math.max(0, parseFloat(document.getElementById('budgetUsdInput').value) || 0);
  const ws = lastData?.settings?.activeWorkspace || 'default';
  const nextMap = { ...(lastData?.settings?.projectBudgets || {}) };
  delete nextMap[projName];
  if (hrs > 0 || usd > 0) nextMap[`${ws}::${projName}`] = { hours: hrs, usd };
  else delete nextMap[`${ws}::${projName}`];
  const data = await mutate('POST', '/api/settings', { projectBudgets: nextMap });
  document.getElementById('budgetModal').close();
  applyServerState(data, false);
}

async function clearProjectBudget() {
  document.getElementById('budgetHoursInput').value = '';
  document.getElementById('budgetUsdInput').value = '';
  await saveProjectBudget();
}

// 5. PRINTABLE CLIENT INVOICE & TIMESHEET GENERATOR
function saveTimesheetPartyPrefs() {
  _safeStorageSet('localStorage', 'wt_ts_from', document.getElementById('tsFromInput')?.value || '');
  _safeStorageSet('localStorage', 'wt_ts_to', document.getElementById('tsToInput')?.value || '');
}

function getFilteredTimesheetData() {
  const projFilter = document.getElementById('tsProjectSelect')?.value || '__all__';
  const period = document.getElementById('tsPeriodSelect')?.value || 'unreported';
  const includeMoney = Boolean(document.getElementById('tsIncludeMoney')?.checked);
  const now = new Date();
  const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  const weekDays = getWeekBoundaries(0);
  const weekStart = weekDays[0].date.getTime();

  const logs = (lastData?.logs || []).filter(l => {
    const { projName } = parseTaskString(l.taskName);
    if (projFilter !== '__all__' && projName !== projFilter) return false;
    if (period === 'unreported' && l.reported) return false;
    if (period === 'this_month' && l.startTime < thisMonthStart) return false;
    if (period === 'last_month' && (l.startTime < lastMonthStart || l.startTime >= thisMonthStart)) return false;
    if (period === 'this_week' && l.startTime < weekStart) return false;
    return true;
  }).sort((a, b) => a.startTime - b.startTime);

  let totalMs = 0;
  let totalUsd = 0;
  const rows = logs.map(l => {
    const { projName, specificTask } = parseTaskString(l.taskName);
    const hrs = (l.duration || 0) / 3600000;
    const rate = Number(l.rate) || 0;
    const amt = hrs * rate;
    totalMs += l.duration || 0;
    totalUsd += amt;
    return {
      dateStr: new Date(l.startTime).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }),
      project: maskText(projName),
      task: maskText(specificTask || projName),
      notes: maskText(l.notes || ''),
      durationStr: formatTextDuration(l.duration || 0),
      hoursDec: hrs.toFixed(2),
      rate,
      amt
    };
  });

  const periodLabels = {
    unreported: `Pending / ${document.getElementById('topUnrepLabel')?.textContent || 'Unreported'}`,
    this_month: now.toLocaleDateString([], { month: 'long', year: 'numeric' }),
    last_month: new Date(now.getFullYear(), now.getMonth() - 1, 1).toLocaleDateString([], { month: 'long', year: 'numeric' }),
    this_week: 'Current Week',
    all: 'All Logged Sessions'
  };

  return {
    rows,
    totalMs,
    totalHoursDec: (totalMs / 3600000).toFixed(2),
    totalDurationStr: formatTextDuration(totalMs),
    totalUsd,
    includeMoney,
    projFilter: projFilter === '__all__' ? 'All Projects' : maskText(projFilter),
    periodLabel: periodLabels[period] || period,
    fromName: (document.getElementById('tsFromInput')?.value || '').trim(),
    toName: (document.getElementById('tsToInput')?.value || '').trim()
  };
}

function openTimesheetModal() {
  const projSel = document.getElementById('tsProjectSelect');
  if (projSel) {
    const projs = Array.from(new Set((lastData?.logs || []).map(l => parseTaskString(l.taskName).projName))).sort();
    projSel.innerHTML = `<option value="__all__">All Projects (${projs.length})</option>` +
      projs.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(maskText(p))}</option>`).join('');
  }
  const fromEl = document.getElementById('tsFromInput');
  const toEl = document.getElementById('tsToInput');
  if (fromEl) fromEl.value = _safeStorageGet('localStorage', 'wt_ts_from') || '';
  if (toEl) toEl.value = _safeStorageGet('localStorage', 'wt_ts_to') || '';
  const moneyChk = document.getElementById('tsIncludeMoney');
  if (moneyChk) moneyChk.checked = lastData?.settings?.showEarnings !== false;
  refreshTimesheetPreview();
  document.getElementById('timesheetModal').showModal();
}

function refreshTimesheetPreview() {
  const box = document.getElementById('timesheetPreviewBox');
  if (!box) return;
  const d = getFilteredTimesheetData();
  if (d.rows.length === 0) {
    box.innerHTML = `<div style="text-align:center; padding:22px; color:var(--text-muted);">No logged sessions match this filter.</div>`;
    return;
  }
  const docTitle = d.includeMoney ? 'INVOICE / TIMESHEET' : 'WORK TIMESHEET';
  const partiesHtml = (d.fromName || d.toName)
    ? `<div class="ts-preview-sub">${d.fromName ? `From: <b>${escapeHtml(d.fromName)}</b>` : ''}${d.fromName && d.toName ? ' · ' : ''}${d.toName ? `To: <b>${escapeHtml(d.toName)}</b>` : ''}</div>`
    : '';
  const tableRows = d.rows
    .map(r => `<tr>
      <td>${escapeHtml(r.dateStr)}</td>
      <td><b>${escapeHtml(r.project)}</b>${r.task !== r.project ? ` — ${escapeHtml(r.task)}` : ''}${r.notes ? `<div style="font-size:0.7rem;color:var(--text-muted);">${escapeHtml(r.notes)}</div>` : ''}</td>
      <td class="num">${r.durationStr} (${r.hoursDec}h)</td>
      ${d.includeMoney ? `<td class="num">$${r.rate.toFixed(2)}</td><td class="num">$${r.amt.toFixed(2)}</td>` : ''}
    </tr>`)
    .join('');
  box.innerHTML = `
    <div class="ts-preview-head">
      <div>
        <div class="ts-preview-title">${docTitle} — ${escapeHtml(d.projFilter)}</div>
        <div class="ts-preview-sub">Period: ${escapeHtml(d.periodLabel)} · ${d.rows.length} ${d.rows.length === 1 ? 'session' : 'sessions'}</div>
        ${partiesHtml}
      </div>
      <div class="ts-preview-sub">${new Date().toLocaleDateString()}</div>
    </div>
    <table class="ts-table">
      <thead>
        <tr>
          <th>Date</th>
          <th>Task &amp; Notes</th>
          <th class="num">Hours</th>
          ${d.includeMoney ? '<th class="num">Rate</th><th class="num">Amount</th>' : ''}
        </tr>
      </thead>
      <tbody>${tableRows}</tbody>
    </table>
    <div class="ts-totals-bar">
      <span>Total Time: ${d.totalDurationStr} (${d.totalHoursDec}h)</span>
      ${d.includeMoney ? `<span style="color:var(--accent);">Total Due: $${d.totalUsd.toFixed(2)} USD</span>` : ''}
    </div>
  `;
}

function copyTimesheetMarkdown() {
  const d = getFilteredTimesheetData();
  if (d.rows.length === 0) return;
  const lines = [
    `# ${d.includeMoney ? 'Invoice & Timesheet' : 'Timesheet'} — ${d.projFilter}`,
    `Period: ${d.periodLabel} | Generated: ${new Date().toLocaleDateString()}`
  ];
  if (d.fromName) lines.push(`From: ${d.fromName}`);
  if (d.toName) lines.push(`Bill To: ${d.toName}`);
  lines.push('');
  if (d.includeMoney) {
    lines.push('| Date | Project / Task | Notes | Hours | Rate | Amount |');
    lines.push('| :--- | :--- | :--- | ---: | ---: | ---: |');
    d.rows.forEach(r => {
      lines.push(`| ${r.dateStr} | ${r.project}: ${r.task} | ${r.notes || '—'} | ${r.hoursDec}h | $${r.rate.toFixed(2)} | $${r.amt.toFixed(2)} |`);
    });
    lines.push(`| **Total** | | | **${d.totalHoursDec}h (${d.totalDurationStr})** | | **$${d.totalUsd.toFixed(2)}** |`);
  } else {
    lines.push('| Date | Project / Task | Notes | Duration |');
    lines.push('| :--- | :--- | :--- | ---: |');
    d.rows.forEach(r => {
      lines.push(`| ${r.dateStr} | ${r.project}: ${r.task} | ${r.notes || '—'} | ${r.durationStr} (${r.hoursDec}h) |`);
    });
    lines.push(`| **Total** | | | **${d.totalDurationStr} (${d.totalHoursDec}h)** |`);
  }
  copyTextToClipboard(lines.join('\n'), 'Copied timesheet as Markdown');
}

function printTimesheetPdf() {
  const d = getFilteredTimesheetData();
  if (d.rows.length === 0) {
    showUndoToast('No sessions to print for this filter', null);
    return;
  }
  const frame = document.getElementById('timesheetPrintFrame');
  if (!frame) return;
  const docTitle = d.includeMoney ? 'INVOICE / TIMESHEET' : 'WORK TIMESHEET';
  const rowsHtml = d.rows
    .map(r => `<tr>
      <td>${escapeHtml(r.dateStr)}</td>
      <td><strong>${escapeHtml(r.project)}</strong>${r.task !== r.project ? ` — ${escapeHtml(r.task)}` : ''}${r.notes ? `<div class="note">${escapeHtml(r.notes)}</div>` : ''}</td>
      <td class="num">${r.durationStr} (${r.hoursDec}h)</td>
      ${d.includeMoney ? `<td class="num">$${r.rate.toFixed(2)}/hr</td><td class="num">$${r.amt.toFixed(2)}</td>` : ''}
    </tr>`)
    .join('');
  const printHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(docTitle)} - ${escapeHtml(d.projFilter)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #111827; padding: 32px 38px; margin: 0; }
    .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #111827; padding-bottom: 16px; margin-bottom: 20px; }
    h1 { font-size: 20px; margin: 0 0 4px; letter-spacing: 0.03em; }
    .meta { font-size: 12.5px; color: #4b5563; line-height: 1.5; }
    .parties { display: flex; gap: 40px; margin-bottom: 18px; font-size: 13px; }
    .party-box strong { display: block; font-size: 11px; text-transform: uppercase; color: #6b7280; margin-bottom: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #4b5563; padding: 8px 8px; border-bottom: 1.5px solid #d1d5db; background: #f9fafb; }
    td { padding: 8px 8px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
    th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .note { font-size: 11.5px; color: #6b7280; margin-top: 2px; }
    .totals { margin-top: 18px; display: flex; justify-content: flex-end; gap: 28px; font-size: 14px; font-weight: 700; padding-top: 12px; border-top: 2px solid #111827; }
    @media print { body { padding: 12px 16px; } }
  </style></head><body>
    <div class="top">
      <div><h1>${escapeHtml(docTitle)}</h1><div class="meta">Project: <strong>${escapeHtml(d.projFilter)}</strong> · Period: ${escapeHtml(d.periodLabel)}</div></div>
      <div class="meta" style="text-align:right;">Date: ${new Date().toLocaleDateString()}<br>Sessions: ${d.rows.length}</div>
    </div>
    ${(d.fromName || d.toName) ? `<div class="parties">${d.fromName ? `<div class="party-box"><strong>From</strong>${escapeHtml(d.fromName)}</div>` : ''}${d.toName ? `<div class="party-box"><strong>Bill To</strong>${escapeHtml(d.toName)}</div>` : ''}</div>` : ''}
    <table><thead><tr><th>Date</th><th>Project &amp; Task</th><th class="num">Hours</th>${d.includeMoney ? '<th class="num">Rate</th><th class="num">Amount</th>' : ''}</tr></thead><tbody>${rowsHtml}</tbody></table>
    <div class="totals"><span>Total Hours: ${d.totalDurationStr} (${d.totalHoursDec}h)</span>${d.includeMoney ? `<span>Total Due: $${d.totalUsd.toFixed(2)} USD</span>` : ''}</div>
  </body></html>`;

  const fdoc = frame.contentWindow.document;
  fdoc.open();
  fdoc.write(printHtml);
  fdoc.close();
  setTimeout(() => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
  }, 120);
}


// === Work Tracker v2.7: Multi-Day Task Progress & Daily Checkpoint Reporting ===
function getTaskPriorReportedMs(target) {
  if (!target || typeof target !== 'object' || !lastData?.logs) return 0;
  const cid = Number(target.chainId) || 0;
  if (cid <= 0) return 0;
  return lastData.logs
    .filter(l => l.reported && Number(l.chainId) === cid)
    .reduce((sum, l) => sum + (Number(l.duration) || 0), 0);
}

function updateActivePriorReportedBadge(active) {
  const el = document.getElementById('activePriorReportedBadge');
  if (!el) return;
  if (!active || !active.taskName) {
    el.style.display = 'none';
    return;
  }
  const priorMs = getTaskPriorReportedMs(active);
  if (priorMs <= 0) {
    el.style.display = 'none';
    return;
  }
  const repWord = (lastData?.settings?.reportingLabel && String(lastData.settings.reportingLabel).trim()) || 'Reported';
  el.style.display = 'inline-flex';
  el.textContent = `✓ ${repWord} earlier on this task: ${formatTextDuration(priorMs)}`;
}

async function handleCheckpointResponse(data, taskName) {
  const repMs = Number(data?._checkpointReportedMs) || 0;
  applyServerState(data, false);
  const repWord = (lastData?.settings?.reportingLabel && String(lastData.settings.reportingLabel).trim()) || 'Reported';
  if (repMs > 0) {
    const mins = getExactMins(repMs);
    try { await navigator.clipboard.writeText(String(mins)); } catch (e) {}
    showUndoToast(`${repWord} ${formatTextDuration(repMs)} (${mins}m copied) — "${maskText(taskName)}" kept On Hold`, null);
  } else {
    showUndoToast(`"${maskText(taskName)}" pinned On Hold for next session`, null);
  }
}

async function checkpointReportActive() {
  if (!activeState) return;
  const notes = isPrivacyMode
    ? activeState.notes
    : (document.getElementById('activeNotes')?.value ?? activeState.notes);
  const taskName = isPrivacyMode
    ? activeState.taskName
    : (document.getElementById('taskInput')?.value.trim() || activeState.taskName);
  const data = await mutate('POST', '/api/checkpoint-report', {
    source: 'active',
    taskName,
    notes,
    keepRunning: false,
    timestamp: Date.now()
  });
  savedDraftTaskInput = '';
  const input = document.getElementById('taskInput');
  if (input && !isPrivacyMode) input.value = '';
  await handleCheckpointResponse(data, taskName);
}

async function checkpointReportParked(parkedId) {
  const target = (lastData?.parked || []).find(p => p.id === parkedId);
  if (!target) return;
  const data = await mutate('POST', '/api/checkpoint-report', {
    source: 'parked',
    parkedId,
    timestamp: Date.now()
  });
  await handleCheckpointResponse(data, target.taskName);
}

async function checkpointReportTaskGroup(taskName) {
  if (!taskName) return;
  const data = await mutate('POST', '/api/checkpoint-report', {
    source: 'task',
    taskName,
    timestamp: Date.now()
  });
  await handleCheckpointResponse(data, taskName);
}
