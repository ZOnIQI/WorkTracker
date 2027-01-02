const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const https = require('https');
const path = require('path');

const APP_VERSION = '2.7.7';
const PORTABLE_FLAG_FILE = path.join(__dirname, 'portable.mode');
const IS_PORTABLE_MODE = fs.existsSync(PORTABLE_FLAG_FILE);
const IS_WINDOWS_APPDATA_DEFAULT =
  !process.env.WT_DATA_DIR &&
  !process.env.WT_DB_FILE &&
  process.platform === 'win32' &&
  Boolean(process.env.APPDATA) &&
  !IS_PORTABLE_MODE;

const DATA_DIR = process.env.WT_DATA_DIR
  ? path.resolve(process.env.WT_DATA_DIR)
  : (IS_WINDOWS_APPDATA_DEFAULT ? path.join(process.env.APPDATA, 'WorkTracker') : __dirname);

const SHOULD_MIGRATE_LEGACY =
  path.resolve(DATA_DIR) !== path.resolve(__dirname) &&
  (IS_WINDOWS_APPDATA_DEFAULT || process.env.WT_MIGRATE_LEGACY === '1');

function ensureDirSync(dirPath) {
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

function writeJsonAtomic(targetPath, payloadObj, keepRollingBak = false) {
  ensureDirSync(path.dirname(targetPath));
  const serialized = JSON.stringify(payloadObj, null, 2);
  const tmpPath = `${targetPath}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, serialized, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  if (keepRollingBak && fs.existsSync(targetPath)) {
    try {
      const st = fs.statSync(targetPath);
      if (st.size > 2) {
        fs.copyFileSync(targetPath, `${targetPath}.bak`);
      }
    } catch (e) {}
  }

  let renamed = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      fs.renameSync(tmpPath, targetPath);
      renamed = true;
      break;
    } catch (err) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      const waitUntil = Date.now() + 25 * (attempt + 1);
      while (Date.now() < waitUntil) { /* brief wait for AV/indexer handle release */ }
    }
  }
  if (!renamed) {
    fs.copyFileSync(tmpPath, targetPath);
    try { fs.unlinkSync(tmpPath); } catch (e) {}
  }
}

function migrateLegacyAppFolderData() {
  if (!SHOULD_MIGRATE_LEGACY) return;
  try {
    ensureDirSync(DATA_DIR);
    const legacyDb = path.join(__dirname, 'db.json');
    const targetDb = path.join(DATA_DIR, 'db.json');
    let migratedAny = false;

    if (!fs.existsSync(targetDb) && fs.existsSync(legacyDb)) {
      fs.copyFileSync(legacyDb, targetDb);
      try {
        fs.renameSync(legacyDb, path.join(__dirname, 'db.migrated-backup.json'));
      } catch (e) {}
      migratedAny = true;
    }

    const legacyCfg = path.join(__dirname, 'config.json');
    const targetCfg = path.join(DATA_DIR, 'config.json');
    if (!fs.existsSync(targetCfg) && fs.existsSync(legacyCfg)) {
      fs.copyFileSync(legacyCfg, targetCfg);
      migratedAny = true;
    }

    const legacyWall = path.join(__dirname, 'custom-wallpaper.img');
    const targetWall = path.join(DATA_DIR, 'custom-wallpaper.img');
    if (!fs.existsSync(targetWall) && fs.existsSync(legacyWall)) {
      fs.copyFileSync(legacyWall, targetWall);
      migratedAny = true;
    }

    const legacyBackups = path.join(__dirname, 'backups');
    const targetBackups = path.join(DATA_DIR, 'backups');
    if (fs.existsSync(legacyBackups)) {
      ensureDirSync(targetBackups);
      for (const f of fs.readdirSync(legacyBackups)) {
        const srcF = path.join(legacyBackups, f);
        const dstF = path.join(targetBackups, f);
        if (!fs.existsSync(dstF) && fs.statSync(srcF).isFile()) {
          fs.copyFileSync(srcF, dstF);
        }
      }
    }

    if (migratedAny) {
      const notePath = path.join(__dirname, 'DATA-LOCATION.txt');
      if (!fs.existsSync(notePath)) {
        fs.writeFileSync(
          notePath,
          `Work Tracker automatically migrated your database and backups to:\r\n${DATA_DIR}\r\n\r\nDeleting or replacing this application folder during updates will NOT affect your saved data.\r\n`,
          'utf8'
        );
      }
      console.log(`Migrated legacy Work Tracker data into ${DATA_DIR}`);
    }
  } catch (e) {
    console.warn('Legacy migration warning:', e.message);
  }
}

migrateLegacyAppFolderData();

const CONFIG_FILE = process.env.WT_CONFIG_FILE ? path.resolve(process.env.WT_CONFIG_FILE) : path.join(DATA_DIR, 'config.json');

function loadRuntimeConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (e) {
    console.warn('Config read warning:', e.message);
  }
  return {};
}

function saveRuntimeConfig(patch) {
  const cur = loadRuntimeConfig();
  const next = { ...cur, ...patch };
  writeJsonAtomic(CONFIG_FILE, next, false);
  return next;
}

const initialCfg = loadRuntimeConfig();
const app = express();
const PORT = Number(process.env.PORT || initialCfg.port || 1234);
const HOST = process.env.HOST || initialCfg.host || (initialCfg.lanAccess ? '0.0.0.0' : '127.0.0.1');
const DB_FILE = process.env.WT_DB_FILE ? path.resolve(process.env.WT_DB_FILE) : path.join(DATA_DIR, 'db.json');
const CUSTOM_WALLPAPER_FILE = path.join(path.dirname(DB_FILE), 'custom-wallpaper.img');
const ALLOWED_WALLPAPERS = ['none', 'midnight-water', 'north-star', 'aurora-mist', 'custom'];
const MAX_BACKUPS = Number(process.env.WT_MAX_BACKUPS || 30);
const AUTO_BACKUP_REFRESH_MS = 15 * 60 * 1000;

function isProtectedOutsideAppDir(targetPath) {
  const appDir = path.resolve(__dirname);
  const resolved = path.resolve(targetPath);
  const rel = path.relative(appDir, resolved);
  return Boolean(rel && (rel.startsWith('..') || path.isAbsolute(rel)));
}

function getBackupDir() {
  const cfg = loadRuntimeConfig();
  const custom = (process.env.WT_BACKUP_DIR || cfg.backupDir || '').trim();
  if (custom) return path.resolve(custom);
  return path.join(path.dirname(DB_FILE), 'backups');
}

function getAutoBackupPassword() {
  const cfg = loadRuntimeConfig();
  return String(process.env.WT_BACKUP_PASSWORD || cfg.backupPassword || '');
}

const SUPPORTED_CURRENCIES = ['EGP', 'EUR', 'GBP', 'SAR', 'AED', 'CAD', 'AUD', 'INR', 'TRY', 'BRL', 'JPY', 'CHF'];

function encryptPayload(plaintextObj, password) {
  const pwd = String(password || '');
  if (pwd.length < 8) throw new Error('Encryption password must be at least 8 characters');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(pwd, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const jsonBuf = Buffer.from(JSON.stringify(plaintextObj, null, 2), 'utf8');
  const encrypted = Buffer.concat([cipher.update(jsonBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: 'wtbak',
    version: 1,
    kdf: 'scrypt',
    kdfParams: { N: 32768, r: 8, p: 1, keylen: 32 },
    cipher: 'aes-256-gcm',
    createdAt: new Date().toISOString(),
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64')
  };
}

function decryptPayload(envelope, password) {
  const pwd = String(password || '');
  if (!pwd) throw new Error('Password is required to decrypt this backup');
  if (!envelope || envelope.format !== 'wtbak' || envelope.cipher !== 'aes-256-gcm') {
    throw new Error('Invalid encrypted backup format');
  }
  const p = envelope.kdfParams || { N: 32768, r: 8, p: 1, keylen: 32 };
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const data = Buffer.from(envelope.data, 'base64');
  const key = crypto.scryptSync(pwd, salt, p.keylen || 32, { N: p.N || 32768, r: p.r || 8, p: p.p || 1, maxmem: 128 * 1024 * 1024 });
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  let decrypted;
  try {
    decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch (e) {
    throw new Error('Incorrect password or corrupted backup file');
  }
  return JSON.parse(decrypted);
}

app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public'), { setHeaders(res) { res.setHeader('Cache-Control', 'no-cache'); } }));

const DEFAULT_SETTINGS = {
  pomoWork: 40,
  pomoRest: 10,
  dailyTargetMins: 120,
  pomoAutoCycle: false,
  goalMode: 'money',
  dailyMoneyTarget: 50,
  planMonthlyUsd: 1000,
  planDailyMins: 120,
  planWorkdaysPerWeek: 5,
  displayCurrency: 'usd',
  secondaryCurrency: 'EGP',
  fxMode: 'session',
  usdToEgp: 50,
  liveUsdToEgp: 50,
  streakMinMins: 120,
  timerSide: 'right',
  forceMobileLayout: false,
  showTimeline: false,
  showHeatmap: true,
  showStatsBar: true,
  showReporting: true,
  showEarnings: true,
  reportingLabel: 'Reported',
  workflowPreset: 'freelancer',
  themeBase: 'midnight',
  accentColor: '#2ea043',
  uiDensity: 'comfortable',
  wallpaper: 'midnight-water',
  wallpaperBlur: 14,
  wallpaperDim: 38,
  wallpaperRev: 0,
  pomoSound: true,
  weekStartDay: 6,
  idlePromptMins: 25,
  customPresets: [],
  projectBudgets: {},
  workspaces: [{ id: 'default', name: 'Work', preset: 'freelancer' }],
  activeWorkspace: 'default'
};

function todayDateStr(ms) {
  const d = ms ? new Date(ms) : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function defaultPomo() {
  return {
    state: 'idle',
    endTime: 0,
    lastNagTime: 0,
    completedToday: 0,
    completedDate: todayDateStr()
  };
}

let cachedState = null;
let lastBackupDate = '';
let lastBackupWriteMs = 0;
let lastRecoveryInfo = null;
let dbReadBlockedByCorruption = false;
const sseClients = new Set();

function emptyState() {
  return {
    active: null,
    parked: [],
    queue: [],
    logs: [],
    fxHistory: {},
    settings: { ...DEFAULT_SETTINGS },
    pomo: defaultPomo()
  };
}

function normalizeState(parsed) {
  const logs = Array.isArray(parsed?.logs) ? parsed.logs : [];
  const rawSettings = parsed?.settings || {};
  const settings = { ...DEFAULT_SETTINGS, ...rawSettings };
  // Seamless migration from v1 db.json
  if (rawSettings.displayCurrency === 'egp_usd') settings.displayCurrency = 'dual';
  else if (rawSettings.displayCurrency === 'egp') settings.displayCurrency = 'local';
  if (!rawSettings.secondaryCurrency && (rawSettings.displayCurrency === 'egp_usd' || rawSettings.displayCurrency === 'egp' || Number(rawSettings.usdToEgp) > 10)) {
    settings.secondaryCurrency = 'EGP';
  }
  if (!SUPPORTED_CURRENCIES.includes(String(settings.secondaryCurrency || '').toUpperCase())) {
    settings.secondaryCurrency = 'EGP';
  } else {
    settings.secondaryCurrency = String(settings.secondaryCurrency).toUpperCase();
  }
  const fxHistory = (parsed?.fxHistory && typeof parsed.fxHistory === 'object') ? parsed.fxHistory : {};
  const pomo = { ...defaultPomo(), ...(parsed?.pomo || {}) };
  const today = todayDateStr();
  if (pomo.completedDate !== today) {
    pomo.completedDate = today;
    pomo.completedToday = 0;
  }

  if (!Array.isArray(settings.workspaces) || settings.workspaces.length === 0) {
    settings.workspaces = [{ id: 'default', name: 'Work', preset: settings.workflowPreset || 'freelancer' }];
  } else {
    settings.workspaces = settings.workspaces
      .filter(w => w && typeof w.id === 'string' && w.id.trim())
      .map(w => ({
        id: String(w.id).trim().slice(0, 40),
        name: String(w.name || w.id).trim().slice(0, 40),
        preset: ['freelancer', 'platform', 'focus', 'custom'].includes(w.preset) ? w.preset : 'freelancer'
      }));
    if (!settings.workspaces.some(w => w.id === 'default')) {
      settings.workspaces.unshift({ id: 'default', name: 'Work', preset: 'freelancer' });
    }
  }
  if (!settings.workspaces.some(w => w.id === settings.activeWorkspace)) {
    settings.activeWorkspace = 'default';
  }
  if (!['dim', 'midnight', 'amoled', 'slate', 'light'].includes(settings.themeBase)) settings.themeBase = 'midnight';
  if (!ALLOWED_WALLPAPERS.includes(settings.wallpaper)) settings.wallpaper = 'midnight-water';
  if (settings.wallpaper === 'custom' && !fs.existsSync(CUSTOM_WALLPAPER_FILE)) {
    settings.wallpaper = 'midnight-water';
  }
  settings.wallpaperBlur = Math.max(0, Math.min(32, Number.isFinite(Number(settings.wallpaperBlur)) ? Math.round(Number(settings.wallpaperBlur)) : 14));
  settings.wallpaperDim = Math.max(5, Math.min(85, Number.isFinite(Number(settings.wallpaperDim)) ? Math.round(Number(settings.wallpaperDim)) : 38));
  settings.wallpaperRev = Number(settings.wallpaperRev) || 0;
  if (!/^#[0-9a-fA-F]{6}$/.test(String(settings.accentColor || ''))) settings.accentColor = '#2ea043';
  if (!['comfortable', 'compact'].includes(settings.uiDensity)) settings.uiDensity = 'comfortable';
  if (![0, 1, 6].includes(Number(settings.weekStartDay))) settings.weekStartDay = 6;
  if (typeof settings.reportingLabel !== 'string' || !settings.reportingLabel.trim()) settings.reportingLabel = 'Reported';
  settings.reportingLabel = settings.reportingLabel.trim().slice(0, 24);
  if (typeof settings.showEarnings !== 'boolean') settings.showEarnings = true;
  if (typeof settings.pomoSound !== 'boolean') settings.pomoSound = true;
  settings.idlePromptMins = Math.max(0, Math.min(240, Number.isFinite(Number(settings.idlePromptMins)) ? Math.round(Number(settings.idlePromptMins)) : 25));
  if (!Array.isArray(settings.customPresets)) settings.customPresets = [];
  settings.customPresets = settings.customPresets
    .filter(cp => cp && typeof cp === 'object' && typeof cp.id === 'string' && typeof cp.name === 'string')
    .slice(0, 16);
  if (!settings.projectBudgets || typeof settings.projectBudgets !== 'object' || Array.isArray(settings.projectBudgets)) {
    settings.projectBudgets = {};
  }

  logs.forEach(log => {
    if (typeof log.reported !== 'boolean') log.reported = false;
    if (typeof log.notes !== 'string') log.notes = '';
    if (typeof log.workspace !== 'string' || !log.workspace.trim()) log.workspace = 'default';
    if (typeof log.rate !== 'number' || isNaN(log.rate)) log.rate = 0;
    if (typeof log.fxRate === 'number' && (isNaN(log.fxRate) || log.fxRate <= 0)) delete log.fxRate;
    if (typeof log.deadlineAt === 'number' && Number.isFinite(log.deadlineAt) && log.deadlineAt > 0) {
      log.deadlineAt = Math.floor(log.deadlineAt);
    } else {
      delete log.deadlineAt;
    }
    if (typeof log.limitMins === 'number' && Number.isFinite(log.limitMins) && log.limitMins > 0) {
      log.limitMins = Math.floor(log.limitMins);
    } else {
      delete log.limitMins;
    }
    if (typeof log.chainId === 'number' && Number.isSafeInteger(log.chainId) && log.chainId > 0) {
      log.chainId = log.chainId;
    } else {
      delete log.chainId;
    }
    if (typeof log.duration !== 'number' || isNaN(log.duration)) {
      log.duration = Math.max(0, (log.endTime || 0) - (log.startTime || 0));
    }
  });

  const rawParked = Array.isArray(parsed?.parked) ? parsed.parked : [];
  const parked = rawParked
    .filter(p => p && typeof p === 'object')
    .map(p => {
      const resolvedId = Number.isSafeInteger(p.id) ? p.id : Date.now() + Math.floor(Math.random() * 1000);
      return {
      id: resolvedId,
      chainId: (typeof p.chainId === 'number' && Number.isSafeInteger(p.chainId) && p.chainId > 0) ? p.chainId : resolvedId,
      workspace: typeof p.workspace === 'string' && p.workspace.trim() ? p.workspace.trim() : 'default',
      taskName: typeof p.taskName === 'string' && p.taskName.trim() ? p.taskName.trim() : 'Task',
      originalStartTime: Number(p.originalStartTime) || Number(p.parkedAt) || Date.now(),
      parkedAt: Number(p.parkedAt) || Date.now(),
      elapsedMs: Math.max(0, Number(p.elapsedMs) || 0),
      notes: typeof p.notes === 'string' ? p.notes : '',
      limitMins: typeof p.limitMins === 'number' && p.limitMins > 0 ? Math.floor(p.limitMins) : 0,
      deadlineAt: typeof p.deadlineAt === 'number' && Number.isFinite(p.deadlineAt) && p.deadlineAt > 0 ? Math.floor(p.deadlineAt) : 0,
      rate: typeof p.rate === 'number' && !isNaN(p.rate) && p.rate >= 0 ? p.rate : 0,
      fxRate: Number(p.fxRate) > 0 ? Number(p.fxRate) : undefined
      };
    });

  const rawQueue = Array.isArray(parsed?.queue) ? parsed.queue : [];
  const queue = rawQueue
    .filter(q => q && typeof q === 'object' && typeof q.taskName === 'string' && q.taskName.trim())
    .map(q => ({
      id: Number.isSafeInteger(q.id) ? q.id : Date.now() + Math.floor(Math.random() * 1000),
      workspace: typeof q.workspace === 'string' && q.workspace.trim() ? q.workspace.trim() : 'default',
      taskName: q.taskName.trim().slice(0, 140),
      rate: typeof q.rate === 'number' && !isNaN(q.rate) && q.rate >= 0 ? q.rate : 0,
      deadlineMins: typeof q.deadlineMins === 'number' && q.deadlineMins > 0 ? Math.floor(q.deadlineMins) : 0
    }));

  let normActive = parsed?.active || null;
  if (normActive && typeof normActive === 'object') {
    if (!(typeof normActive.chainId === 'number' && Number.isSafeInteger(normActive.chainId) && normActive.chainId > 0)) {
      normActive.chainId = Number.isSafeInteger(normActive.id) && normActive.id > 0 ? normActive.id : Date.now();
    }
  }

  return {
    active: normActive,
    parked,
    queue,
    logs,
    fxHistory,
    settings,
    pomo
  };
}

function tryRecoverStateFromFallbacks(quarantinedName) {
  const candidates = [];
  const bakFile = `${DB_FILE}.bak`;
  if (fs.existsSync(bakFile)) candidates.push({ label: path.basename(bakFile), fullPath: bakFile });
  try {
    const bDir = getBackupDir();
    if (fs.existsSync(bDir)) {
      const plainSnaps = fs
        .readdirSync(bDir)
        .filter(f => (f.startsWith('db_backup_') || f.startsWith('pre_restore_')) && f.endsWith('.json'))
        .sort()
        .reverse();
      for (const f of plainSnaps) {
        candidates.push({ label: f, fullPath: path.join(bDir, f) });
      }
    }
  } catch (e) {}

  for (const c of candidates) {
    try {
      const raw = fs.readFileSync(c.fullPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.logs)) {
        const normalized = normalizeState(parsed);
        writeJsonAtomic(DB_FILE, normalized, true);
        lastRecoveryInfo = {
          recoveredAt: new Date().toISOString(),
          sourceFile: c.label,
          quarantinedFile: quarantinedName
        };
        dbReadBlockedByCorruption = false;
        console.warn(`Recovered corrupted db.json automatically from ${c.label}`);
        return normalized;
      }
    } catch (e) {}
  }
  return null;
}

function readData() {
  if (cachedState) {
    const today = todayDateStr();
    if (cachedState.pomo && cachedState.pomo.completedDate !== today) {
      cachedState.pomo.completedDate = today;
      cachedState.pomo.completedToday = 0;
    }
    return cachedState;
  }
  if (!fs.existsSync(DB_FILE)) {
    const recoveredIfDeleted = tryRecoverStateFromFallbacks('');
    if (recoveredIfDeleted) {
      cachedState = recoveredIfDeleted;
      return cachedState;
    }
    cachedState = emptyState();
    return cachedState;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    if (!raw || !raw.trim()) throw new Error('Empty database file');
    cachedState = normalizeState(JSON.parse(raw));
    dbReadBlockedByCorruption = false;
    return cachedState;
  } catch (e) {
    console.error('Error reading db.json:', e.message);
    const qName = `db.corrupt-${Date.now()}.json`;
    try {
      fs.copyFileSync(DB_FILE, path.join(path.dirname(DB_FILE), qName));
    } catch (copyErr) {}
    const recovered = tryRecoverStateFromFallbacks(qName);
    if (recovered) {
      cachedState = recovered;
      return cachedState;
    }
    dbReadBlockedByCorruption = true;
    lastRecoveryInfo = {
      recoveredAt: null,
      sourceFile: null,
      quarantinedFile: qName,
      needsManualRestore: true
    };
    cachedState = emptyState();
    return cachedState;
  }
}

function getEffectiveSnapshotFx(data) {
  const today = todayDateStr();
  if (data.fxHistory && Number(data.fxHistory[today]) > 0) return Number(data.fxHistory[today]);
  if (Number(data.settings?.liveUsdToEgp) > 0) return Number(data.settings.liveUsdToEgp);
  return Number(data.settings?.usdToEgp) || 50;
}

function fetchJsonHttps(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 6000 }, res => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let raw = '';
      res.on('data', c => (raw += c));
      res.on('end', () => {
        try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

async function refreshLiveFx(targetCodeOverride) {
  const data = readData();
  const code = String(targetCodeOverride || data.settings?.secondaryCurrency || 'EGP').toUpperCase();
  const codeLower = code.toLowerCase();
  let liveRate = 0;
  try {
    const j1 = await fetchJsonHttps('https://open.er-api.com/v6/latest/USD');
    if (j1 && j1.rates && Number(j1.rates[code]) > 0) {
      liveRate = Math.round(Number(j1.rates[code]) * 1000) / 1000;
    }
  } catch (e) {}
  if (!liveRate) {
    try {
      const j2 = await fetchJsonHttps('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json');
      if (j2 && j2.usd && Number(j2.usd[codeLower]) > 0) {
        liveRate = Math.round(Number(j2.usd[codeLower]) * 1000) / 1000;
      }
    } catch (e) {}
  }
  if (liveRate > 0) {
    const today = todayDateStr();
    if (!data.fxHistory) data.fxHistory = {};
    data.fxHistory[today] = liveRate;
    data.settings.liveUsdToEgp = liveRate;
    const keys = Object.keys(data.fxHistory).sort();
    if (keys.length > 400) {
      keys.slice(0, keys.length - 400).forEach(k => delete data.fxHistory[k]);
    }
    saveData(data, true);
    return liveRate;
  }
  return null;
}
const refreshLiveUsdToEgp = refreshLiveFx;

setTimeout(() => { refreshLiveUsdToEgp().catch(() => {}); }, 2500);
setInterval(() => { refreshLiveUsdToEgp().catch(() => {}); }, 6 * 3600 * 1000);

function pruneOldBackups(dir) {
  try {
    const bDir = dir || getBackupDir();
    if (!fs.existsSync(bDir)) return;
    const files = fs
      .readdirSync(bDir)
      .filter(f => f.startsWith('db_backup_') && (f.endsWith('.json') || f.endsWith('.wtbak')))
      .sort();
    if (files.length > MAX_BACKUPS) {
      files.slice(0, files.length - MAX_BACKUPS).forEach(f => {
        try { fs.unlinkSync(path.join(bDir, f)); } catch (e) {}
      });
    }
  } catch (e) {}
}

function writeBackupSnapshot(data, prefix = 'db_backup', forceName = '') {
  const bDir = getBackupDir();
  if (!fs.existsSync(bDir)) fs.mkdirSync(bDir, { recursive: true });
  const pwd = getAutoBackupPassword();
  const stamp = forceName || todayDateStr();
  if (pwd && pwd.length >= 8) {
    const outPath = path.join(bDir, `${prefix}_${stamp}.wtbak`);
    const envelope = encryptPayload(data, pwd);
    fs.writeFileSync(outPath, JSON.stringify(envelope, null, 2));
    pruneOldBackups(bDir);
    return { path: outPath, encrypted: true };
  } else {
    const outPath = path.join(bDir, `${prefix}_${stamp}.json`);
    fs.writeFileSync(outPath, JSON.stringify(data, null, 2));
    pruneOldBackups(bDir);
    return { path: outPath, encrypted: false };
  }
}

function broadcastState(data, metaOnly = false) {
  if (sseClients.size === 0) return;
  const payload = `data: ${JSON.stringify({ ...data, _metaOnly: metaOnly })}\n\n`;
  sseClients.forEach(client => {
    try { client.write(payload); } catch (e) { sseClients.delete(client); }
  });
}

function saveData(data, metaOnly = false) {
  cachedState = data;
  if (metaOnly && dbReadBlockedByCorruption) {
    broadcastState(data, metaOnly);
    return;
  }
  if (!metaOnly) {
    dbReadBlockedByCorruption = false;
  }
  try {
    writeJsonAtomic(DB_FILE, data, true);

    const today = todayDateStr();
    const nowMs = Date.now();
    const bDir = getBackupDir();
    const pwd = getAutoBackupPassword();
    const ext = (pwd && pwd.length >= 8) ? 'wtbak' : 'json';
    const backupPath = path.join(bDir, `db_backup_${today}.${ext}`);
    const needNewDaySnap = lastBackupDate !== today || !fs.existsSync(backupPath);
    const needIntradayRefresh = !metaOnly && (nowMs - lastBackupWriteMs >= AUTO_BACKUP_REFRESH_MS);

    if (needNewDaySnap || needIntradayRefresh) {
      writeBackupSnapshot(data, 'db_backup', today);
      lastBackupDate = today;
      lastBackupWriteMs = nowMs;
    }
  } catch (err) {
    console.warn('Persist warning:', err.message);
  }
  broadcastState(data, metaOnly);
}

function getBaseTaskName(name) {
  if (!name) return 'Task';
  const str = String(name).trim();
  const lastSpace = str.lastIndexOf(' ');
  if (lastSpace !== -1) {
    const lastPart = str.slice(lastSpace + 1).replace(/[\(\)#\-]/g, '');
    if (/^\d+$/.test(lastPart)) {
      let base = str.slice(0, lastSpace).trim();
      while (base.endsWith('-') || base.endsWith('#') || base.endsWith(':') || base.endsWith('_')) {
        base = base.slice(0, -1).trim();
      }
      if (base.length > 0) return base;
    }
  }
  return str;
}

function getElapsedMs(active, now) {
  if (!active) return 0;
  const pausedTotal =
    (active.pausedMs || 0) + (active.isPaused ? Math.max(0, now - active.pauseStart) : 0);
  const liveSegment = Math.max(0, now - active.startTime - pausedTotal);
  return Math.max(0, liveSegment + (active.priorDuration || 0));
}

function isSameLocalDay(msA, msB) {
  const a = new Date(msA);
  const b = new Date(msB);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function getOverlapMsForDayServer(startTime, endTime, duration, targetDayDate) {
  if (!duration || duration <= 0) return 0;
  const dayStart = new Date(
    targetDayDate.getFullYear(),
    targetDayDate.getMonth(),
    targetDayDate.getDate(),
    0, 0, 0, 0
  ).getTime();
  const dayEnd = dayStart + 86400000;
  const s = Number(startTime) || 0;
  const e = Number(endTime) || s + duration;
  if (s >= dayStart && e <= dayEnd) return duration;
  if (e <= dayStart || s >= dayEnd) return 0;
  const overlapSpan = Math.max(0, Math.min(e, dayEnd) - maxNum(s, dayStart));
  const totalSpan = Math.max(1, e - s);
  const ratio = Math.min(1, duration / totalSpan);
  return Math.round(overlapSpan * ratio);
}
function maxNum(a, b) { return a > b ? a : b; }

function formatTextDurationServer(ms) {
  const totalMin = Math.floor(Math.max(0, ms) / 60000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return `${hours}h ${mins}m`;
}

function formatHMSServer(ms) {
  const totalSec = Math.floor(Math.max(0, ms) / 1000);
  const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
  const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function parkActiveSession(data, now, notesOverride, taskNameOverride) {
  if (!data.active) return null;
  const elapsedMs = getElapsedMs(data.active, now);
  const taskName = (typeof taskNameOverride === 'string' && taskNameOverride.trim())
    ? taskNameOverride.trim()
    : data.active.taskName;
  const notes = notesOverride !== undefined ? String(notesOverride) : (data.active.notes || '');
  const resolvedId = data.active.id || now;
  const parkedEntry = {
    id: resolvedId,
    chainId: (Number.isSafeInteger(data.active.chainId) && data.active.chainId > 0) ? data.active.chainId : resolvedId,
    workspace: data.active.workspace || data.settings?.activeWorkspace || 'default',
    taskName,
    originalStartTime: data.active.originalStartTime || data.active.startTime || now,
    parkedAt: now,
    elapsedMs,
    notes,
    limitMins: Number(data.active.limitMins) > 0 ? Math.floor(Number(data.active.limitMins)) : 0,
    deadlineAt: Number(data.active.deadlineAt) > 0 ? Math.floor(Number(data.active.deadlineAt)) : 0,
    rate: Math.max(0, Number(data.active.rate) || 0),
    fxRate: Number(data.active.fxRate) > 0 ? Number(data.active.fxRate) : getEffectiveSnapshotFx(data)
  };
  if (!Array.isArray(data.parked)) data.parked = [];
  data.parked = data.parked.filter(p => p.id !== parkedEntry.id);
  data.parked.unshift(parkedEntry);
  data.active = null;
  return parkedEntry;
}

function finalizeActiveSession(data, endTime, notesOverride) {
  if (!data.active) return;
  const totalDuration = getElapsedMs(data.active, endTime);
  const effectiveStart = data.active.originalStartTime || data.active.startTime;
  const notes = notesOverride !== undefined ? notesOverride : data.active.notes || '';
  const taskName = data.active.taskName;
  const rate = Math.max(0, Number(data.active.rate) || 0);
  const fxRate = Number(data.active.fxRate) > 0 ? Number(data.active.fxRate) : getEffectiveSnapshotFx(data);
  const workspace = data.active.workspace || data.settings?.activeWorkspace || 'default';
  const deadlineAt = Number(data.active.deadlineAt) > 0 ? Math.floor(Number(data.active.deadlineAt)) : 0;
  const limitMins = Number(data.active.limitMins) > 0 ? Math.floor(Number(data.active.limitMins)) : 0;
  const chainId = (Number.isSafeInteger(data.active.chainId) && data.active.chainId > 0)
    ? data.active.chainId
    : (Number.isSafeInteger(data.active.id) && data.active.id > 0 ? data.active.id : 0);
  const extraMeta = {
    ...(deadlineAt > 0 ? { deadlineAt } : {}),
    ...(limitMins > 0 ? { limitMins } : {}),
    ...(chainId > 0 ? { chainId } : {})
  };
  const baseId = data.active.id || endTime;

  if (!isSameLocalDay(effectiveStart, endTime) && endTime > effectiveStart && totalDuration > 0) {
    const rawSpan = endTime - effectiveStart;
    const ratio = Math.min(1, totalDuration / rawSpan);
    let cursor = effectiveStart;
    let idOffset = 0;

    while (cursor < endTime) {
      const d = new Date(cursor);
      const nextMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
      const segEnd = Math.min(endTime, nextMidnight);
      const segDuration = Math.max(1000, Math.round((segEnd - cursor) * ratio));
      const dayKey = todayDateStr(cursor);
      const segFx = Number(data.fxHistory?.[dayKey]) > 0 ? Number(data.fxHistory[dayKey]) : fxRate;

      data.logs.unshift({
        id: baseId + idOffset,
        taskName,
        startTime: cursor,
        endTime: segEnd - 1,
        duration: segDuration,
        notes,
        rate,
        fxRate: segFx,
        reported: false,
        workspace,
        ...extraMeta
      });

      cursor = nextMidnight;
      idOffset += 1;
    }
    data.logs.sort((a, b) => b.endTime - a.endTime);
  } else {
    data.logs.unshift({
      id: baseId,
      taskName,
      startTime: effectiveStart,
      endTime,
      duration: totalDuration,
      notes,
      rate,
      fxRate,
      reported: false,
      workspace,
      ...extraMeta
    });
  }

  data.active = null;
}

app.get('/api/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  res.write(`data: ${JSON.stringify(readData())}\n\n`);
  sseClients.add(res);

  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch (e) { clearInterval(heartbeat); sseClients.delete(res); }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

app.get('/api/state', (req, res) => {
  res.json(readData());
});

app.post('/api/fx-refresh', async (req, res) => {
  const code = req.body?.currency ? String(req.body.currency).toUpperCase() : null;
  if (code && SUPPORTED_CURRENCIES.includes(code)) {
    const d = readData();
    d.settings.secondaryCurrency = code;
    saveData(d, true);
  }
  const live = await refreshLiveFx(code);
  res.json({ ok: Boolean(live), liveRate: live, state: readData() });
});

app.get('/api/status', (req, res) => {
  const data = readData();
  const now = Date.now();
  const todayDate = new Date(now);
  let todayMs = 0;

  data.logs.forEach(l => {
    todayMs += getOverlapMsForDayServer(l.startTime, l.endTime, l.duration, todayDate);
  });
  (data.parked || []).forEach(p => {
    const pStart = p.originalStartTime || p.parkedAt || now;
    const pEnd = p.parkedAt || now;
    todayMs += getOverlapMsForDayServer(pStart, pEnd, p.elapsedMs || 0, todayDate);
  });

  let statusLine = '';
  if (data.active) {
    const elapsed = getElapsedMs(data.active, now);
    const effStart = data.active.originalStartTime || data.active.startTime;
    todayMs += getOverlapMsForDayServer(effStart, now, elapsed, todayDate);
    const icon = data.active.isPaused ? '⏸' : '▶';
    const pausedSuffix = data.active.isPaused ? ' [PAUSED]' : '';
    statusLine = `${icon} ${data.active.taskName} (${formatHMSServer(elapsed)}${pausedSuffix}) | Today: ${formatTextDurationServer(todayMs)}`;
  } else if ((data.parked || []).length > 0) {
    statusLine = `⏸ Idle (${data.parked.length} on hold) | Today: ${formatTextDurationServer(todayMs)}`;
  } else {
    statusLine = `⏹ Idle | Today: ${formatTextDurationServer(todayMs)}`;
  }

  if (req.query.format === 'json') {
    const elapsedNow = data.active ? getElapsedMs(data.active, now) : 0;
    const rawTask = data.active ? String(data.active.taskName || 'Task').trim() : '';
    const shortTask = rawTask ? rawTask.split(':')[0].trim().slice(0, 16) : '—';
    return res.json({
      status: data.active ? (data.active.isPaused ? 'paused' : 'running') : 'idle',
      taskName: data.active ? data.active.taskName : null,
      elapsedMs: elapsedNow,
      todayMs,
      text: statusLine,
      stateLabel: data.active ? (data.active.isPaused ? 'Paused' : 'Running') : 'Idle',
      taskLabel: shortTask,
      sessionLabel: data.active ? formatTextDurationServer(elapsedNow) : '—',
      todayLabel: formatTextDurationServer(todayMs)
    });
  }

  res.set('Content-Type', 'text/plain; charset=utf-8');
  res.send(statusLine + '\n');
});

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    version: APP_VERSION,
    dataDir: path.dirname(DB_FILE),
    dbFile: DB_FILE,
    backupDir: getBackupDir(),
    protectedOutsideAppDir: isProtectedOutsideAppDir(DB_FILE),
    portableMode: IS_PORTABLE_MODE,
    autoEncrypt: getAutoBackupPassword().length >= 8,
    recoveryInfo: lastRecoveryInfo
  });
});

app.post('/api/toggle', (req, res) => {
  const data = readData();
  const now = Date.now();
  const action = req.query.action || req.body?.action || 'toggle';

  if (!data.active) {
    const fallbackTask = data.logs[0]?.taskName || 'Task';
    const fallbackRate = Number(data.logs[0]?.rate) > 0 ? Number(data.logs[0].rate) : 25;
    const taskName =
      req.body?.taskName && String(req.body.taskName).trim()
        ? String(req.body.taskName).trim()
        : fallbackTask;
    data.active = {
      workspace: data.settings?.activeWorkspace || 'default',
      taskName,
      startTime: now,
      pausedMs: 0,
      isPaused: false,
      pauseStart: null,
      priorDuration: 0,
      notes: '',
      limitMins: 0,
      deadlineAt: 0,
      rate: fallbackRate,
      fxRate: getEffectiveSnapshotFx(data),
      id: now,
      chainId: now
    };
    saveData(data);
    return res.json(data);
  }

  if (action === 'stop') {
    finalizeActiveSession(data, now);
    if (data.pomo.state === 'work' || data.pomo.state === 'nagWork') {
      data.pomo.state = 'idle';
      data.pomo.endTime = 0;
    }
    saveData(data);
    return res.json(data);
  }

  if (data.active.isPaused) {
    data.active.pausedMs = (data.active.pausedMs || 0) + Math.max(0, now - data.active.pauseStart);
    data.active.isPaused = false;
    data.active.pauseStart = null;
  } else {
    data.active.isPaused = true;
    data.active.pauseStart = now;
  }
  saveData(data, true);
  res.json(data);
});

app.post('/api/settings', (req, res) => {
  const data = readData();
  const {
    pomoWork, pomoRest, dailyTargetMins, pomoAutoCycle,
    goalMode, dailyMoneyTarget, planMonthlyUsd, planDailyMins, planWorkdaysPerWeek,
    displayCurrency, secondaryCurrency, fxMode, usdToEgp, streakMinMins,
    timerSide, forceMobileLayout, showTimeline, showHeatmap, showGoalBar, showPomodoro, showQuickTasks, showStatsBar, showReporting,
    showEarnings, reportingLabel, workflowPreset, themeBase, accentColor, uiDensity, pomoSound, weekStartDay, workspaces, activeWorkspace,
    wallpaper, wallpaperBlur, wallpaperDim, idlePromptMins, customPresets, projectBudgets
  } = req.body || {};
  if (typeof pomoWork === 'number' && pomoWork > 0) data.settings.pomoWork = pomoWork;
  if (typeof pomoRest === 'number' && pomoRest > 0) data.settings.pomoRest = pomoRest;
  if (typeof dailyTargetMins === 'number' && dailyTargetMins >= 0) data.settings.dailyTargetMins = dailyTargetMins;
  if (typeof pomoAutoCycle === 'boolean') data.settings.pomoAutoCycle = pomoAutoCycle;
  if (goalMode === 'money' || goalMode === 'hours') data.settings.goalMode = goalMode;
  if (typeof dailyMoneyTarget === 'number' && dailyMoneyTarget >= 0) data.settings.dailyMoneyTarget = dailyMoneyTarget;
  if (typeof planMonthlyUsd === 'number' && planMonthlyUsd > 0) data.settings.planMonthlyUsd = planMonthlyUsd;
  if (typeof planDailyMins === 'number' && planDailyMins >= 15) data.settings.planDailyMins = planDailyMins;
  if (typeof planWorkdaysPerWeek === 'number' && planWorkdaysPerWeek >= 1 && planWorkdaysPerWeek <= 7) {
    data.settings.planWorkdaysPerWeek = planWorkdaysPerWeek;
  }
  if (['dual', 'local', 'usd', 'egp_usd', 'egp'].includes(displayCurrency)) {
    data.settings.displayCurrency = displayCurrency === 'egp_usd' ? 'dual' : (displayCurrency === 'egp' ? 'local' : displayCurrency);
  }
  if (secondaryCurrency && SUPPORTED_CURRENCIES.includes(String(secondaryCurrency).toUpperCase())) {
    data.settings.secondaryCurrency = String(secondaryCurrency).toUpperCase();
  }
  if (typeof showReporting === 'boolean') data.settings.showReporting = showReporting;
  if (['session', 'month_avg', 'manual'].includes(fxMode)) data.settings.fxMode = fxMode;
  if (typeof usdToEgp === 'number' && usdToEgp > 0) data.settings.usdToEgp = usdToEgp;
  if (typeof streakMinMins === 'number' && streakMinMins >= 1) data.settings.streakMinMins = streakMinMins;
  if (timerSide === 'left' || timerSide === 'right') data.settings.timerSide = timerSide;
  if (typeof forceMobileLayout === 'boolean') data.settings.forceMobileLayout = forceMobileLayout;
  if (typeof showTimeline === 'boolean') data.settings.showTimeline = showTimeline;
  if (typeof showHeatmap === 'boolean') data.settings.showHeatmap = showHeatmap;
  if (typeof showGoalBar === 'boolean') data.settings.showGoalBar = showGoalBar;
  if (typeof showPomodoro === 'boolean') data.settings.showPomodoro = showPomodoro;
  if (typeof showQuickTasks === 'boolean') data.settings.showQuickTasks = showQuickTasks;
  if (typeof showStatsBar === 'boolean') data.settings.showStatsBar = showStatsBar;
  if (typeof showEarnings === 'boolean') data.settings.showEarnings = showEarnings;
  if (typeof reportingLabel === 'string' && reportingLabel.trim()) {
    data.settings.reportingLabel = reportingLabel.trim().slice(0, 24);
  }
  if (typeof workflowPreset === 'string' && (['freelancer', 'platform', 'focus', 'custom'].includes(workflowPreset) || workflowPreset.startsWith('cp_'))) {
    data.settings.workflowPreset = workflowPreset.slice(0, 48);
  }
  if (typeof idlePromptMins === 'number' && Number.isFinite(idlePromptMins)) {
    data.settings.idlePromptMins = Math.max(0, Math.min(240, Math.round(idlePromptMins)));
  }
  if (Array.isArray(customPresets)) {
    data.settings.customPresets = customPresets
      .filter(cp => cp && typeof cp === 'object' && typeof cp.id === 'string' && typeof cp.name === 'string' && cp.name.trim())
      .map(cp => ({ ...cp, id: String(cp.id).slice(0, 48), name: String(cp.name).trim().slice(0, 32) }))
      .slice(0, 16);
  }
  if (projectBudgets && typeof projectBudgets === 'object' && !Array.isArray(projectBudgets)) {
    const cleanedBudgets = {};
    Object.entries(projectBudgets).forEach(([k, v]) => {
      if (!v || typeof v !== 'object') return;
      const hrs = Math.max(0, Number(v.hours) || 0);
      const usd = Math.max(0, Number(v.usd) || 0);
      if (hrs > 0 || usd > 0) {
        cleanedBudgets[String(k).slice(0, 120)] = { hours: hrs, usd };
      }
    });
    data.settings.projectBudgets = cleanedBudgets;
  }
  if (['dim', 'midnight', 'amoled', 'slate', 'light'].includes(themeBase)) {
    data.settings.themeBase = themeBase;
  }
  if (typeof accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(accentColor.trim())) {
    data.settings.accentColor = accentColor.trim();
  }
  if (['comfortable', 'compact'].includes(uiDensity)) {
    data.settings.uiDensity = uiDensity;
  }
  if (ALLOWED_WALLPAPERS.includes(wallpaper)) {
    data.settings.wallpaper = (wallpaper === 'custom' && !fs.existsSync(CUSTOM_WALLPAPER_FILE)) ? 'midnight-water' : wallpaper;
  }
  if (typeof wallpaperBlur === 'number' && Number.isFinite(wallpaperBlur)) {
    data.settings.wallpaperBlur = Math.max(0, Math.min(32, Math.round(wallpaperBlur)));
  }
  if (typeof wallpaperDim === 'number' && Number.isFinite(wallpaperDim)) {
    data.settings.wallpaperDim = Math.max(5, Math.min(85, Math.round(wallpaperDim)));
  }
  if (typeof pomoSound === 'boolean') data.settings.pomoSound = pomoSound;
  if ([0, 1, 6].includes(Number(weekStartDay))) data.settings.weekStartDay = Number(weekStartDay);
  if (Array.isArray(workspaces) && workspaces.length > 0) {
    const cleaned = workspaces
      .filter(w => w && typeof w.id === 'string' && w.id.trim())
      .map(w => ({
        id: String(w.id).trim().slice(0, 40),
        name: String(w.name || w.id).trim().slice(0, 40),
        preset: ['freelancer', 'platform', 'focus', 'custom'].includes(w.preset) ? w.preset : 'freelancer'
      }));
    if (!cleaned.some(w => w.id === 'default')) {
      cleaned.unshift({ id: 'default', name: 'Work', preset: 'freelancer' });
    }
    const validIds = new Set(cleaned.map(w => w.id));
    data.logs.forEach(l => {
      if (!validIds.has(l.workspace || 'default')) l.workspace = 'default';
    });
    (data.parked || []).forEach(p => {
      if (!validIds.has(p.workspace || 'default')) p.workspace = 'default';
    });
    (data.queue || []).forEach(q => {
      if (!validIds.has(q.workspace || 'default')) q.workspace = 'default';
    });
    data.settings.workspaces = cleaned;
  }
  if (typeof activeWorkspace === 'string' && (data.settings.workspaces || []).some(w => w.id === activeWorkspace)) {
    const prevWs = data.settings.activeWorkspace || 'default';
    if (activeWorkspace !== prevWs && data.active && (data.active.workspace || 'default') !== activeWorkspace) {
      parkActiveSession(data, Date.now());
      if (data.pomo.state === 'work' || data.pomo.state === 'nagWork') {
        data.pomo.state = 'idle';
        data.pomo.endTime = 0;
      }
    }
    data.settings.activeWorkspace = activeWorkspace;
  }
  saveData(data, true);
  res.json(data);
});

app.post('/api/pomo', (req, res) => {
  const data = readData();
  const { state, endTime, lastNagTime, incrementCompleted } = req.body || {};
  const today = todayDateStr();
  if (data.pomo.completedDate !== today) {
    data.pomo.completedDate = today;
    data.pomo.completedToday = 0;
  }
  if (typeof state === 'string') data.pomo.state = state;
  if (typeof endTime === 'number') data.pomo.endTime = endTime;
  if (typeof lastNagTime === 'number') data.pomo.lastNagTime = lastNagTime;
  if (incrementCompleted) data.pomo.completedToday = (data.pomo.completedToday || 0) + 1;
  saveData(data, true);
  res.json(data);
});

app.post('/api/start', (req, res) => {
  const { taskName, clientId, timestamp, notes, limitMins, deadlineAt, rate, holdCurrent } = req.body || {};
  const data = readData();
  const now = timestamp || Date.now();
  const targetWs = data.settings?.activeWorkspace || 'default';
  const cleanName = taskName && String(taskName).trim() ? String(taskName).trim() : 'Task';

  if (data.active) {
    if (holdCurrent) parkActiveSession(data, now);
    else finalizeActiveSession(data, now);
  }

  // Only auto-resume an On-Hold card if notes aren't explicitly specifying a different Task ID
  const incomingNoteTrim = typeof notes === 'string' ? notes.trim() : '';
  const existingParkedIdx = (data.parked || []).findIndex(p => {
    if (p.taskName !== cleanName || (p.workspace || 'default') !== targetWs) return false;
    const pNote = (p.notes || '').trim();
    if (incomingNoteTrim && pNote && incomingNoteTrim !== pNote) return false;
    return true;
  });
  if (existingParkedIdx !== -1) {
    const item = data.parked.splice(existingParkedIdx, 1)[0];
    const reqDeadline = typeof deadlineAt === 'number' && Number.isFinite(deadlineAt) && deadlineAt > 0 ? Math.floor(deadlineAt) : 0;
    const reqLimit = typeof limitMins === 'number' && limitMins > 0 ? limitMins : 0;
    const actId = item.id || (Number.isSafeInteger(clientId) ? clientId : now + 1);
    data.active = {
      workspace: item.workspace || targetWs,
      taskName: item.taskName,
      startTime: now,
      pausedMs: 0,
      isPaused: false,
      pauseStart: null,
      priorDuration: item.elapsedMs || 0,
      originalStartTime: item.originalStartTime || now,
      notes: notes ? String(notes) : (item.notes || ''),
      limitMins: reqLimit > 0 ? reqLimit : (item.limitMins || 0),
      deadlineAt: reqDeadline > 0 ? reqDeadline : (item.deadlineAt || 0),
      rate: typeof rate === 'number' && rate > 0 ? rate : (Number(item.rate) || 0),
      fxRate: Number(item.fxRate) > 0 ? Number(item.fxRate) : getEffectiveSnapshotFx(data),
      id: actId,
      chainId: (Number.isSafeInteger(item.chainId) && item.chainId > 0) ? item.chainId : actId
    };
    saveData(data);
    return res.json(data);
  }

  const resolvedDeadline = typeof deadlineAt === 'number' && Number.isFinite(deadlineAt) && deadlineAt > 0 ? Math.floor(deadlineAt) : 0;
  const freshId = Number.isSafeInteger(clientId) ? clientId : now + 1;

  data.active = {
    workspace: targetWs,
    taskName: cleanName,
    startTime: now,
    pausedMs: 0,
    isPaused: false,
    pauseStart: null,
    priorDuration: 0,
    notes: notes ? String(notes) : '',
    limitMins: typeof limitMins === 'number' && limitMins > 0 ? limitMins : 0,
    deadlineAt: resolvedDeadline,
    rate: typeof rate === 'number' && rate >= 0 ? rate : 0,
    fxRate: getEffectiveSnapshotFx(data),
    id: freshId,
    chainId: freshId
  };
  saveData(data);
  res.json(data);
});

app.post('/api/discard', (req, res) => {
  const data = readData();
  if (!data.active) return res.status(400).json({ error: 'No timer running' });
  data.active = null;
  if (data.pomo.state === 'work' || data.pomo.state === 'nagWork') {
    data.pomo.state = 'idle';
    data.pomo.endTime = 0;
  }
  saveData(data, true);
  res.json(data);
});

app.post('/api/restore-active', (req, res) => {
  const data = readData();
  if (req.body && req.body.active && !data.active) {
    data.active = req.body.active;
    saveData(data, true);
  }
  res.json(data);
});

app.post('/api/active-notes', (req, res) => {
  const data = readData();
  if (data.active) {
    if (typeof req.body.notes === 'string') data.active.notes = req.body.notes;
    if (typeof req.body.taskName === 'string' && req.body.taskName.trim()) {
      data.active.taskName = req.body.taskName.trim();
    }
    if (typeof req.body.limitMins === 'number' && req.body.limitMins >= 0) {
      data.active.limitMins = req.body.limitMins;
    }
    if (typeof req.body.deadlineAt === 'number' && Number.isFinite(req.body.deadlineAt) && req.body.deadlineAt >= 0) {
      data.active.deadlineAt = req.body.deadlineAt > 0 ? Math.floor(req.body.deadlineAt) : 0;
    }
    if (typeof req.body.rate === 'number' && !isNaN(req.body.rate) && req.body.rate >= 0) {
      data.active.rate = req.body.rate;
    }
    saveData(data, true);
  }
  res.json(data);
});

app.post('/api/queue', (req, res) => {
  const { taskName, rate, deadlineMins } = req.body || {};
  const cleanName = typeof taskName === 'string' ? taskName.trim().slice(0, 140) : '';
  if (!cleanName) return res.status(400).json({ error: 'Task name is required' });
  const data = readData();
  if (!Array.isArray(data.queue)) data.queue = [];
  data.queue.push({
    id: Date.now() + Math.floor(Math.random() * 1000),
    workspace: data.settings?.activeWorkspace || 'default',
    taskName: cleanName,
    rate: typeof rate === 'number' && !isNaN(rate) && rate >= 0 ? rate : 0,
    deadlineMins: typeof deadlineMins === 'number' && deadlineMins > 0 ? Math.floor(deadlineMins) : 0
  });
  saveData(data, true);
  res.json(data);
});

app.delete('/api/queue/:id', (req, res) => {
  const parsedId = parseInt(req.params.id, 10);
  const data = readData();
  if (Array.isArray(data.queue)) {
    data.queue = data.queue.filter(q => q.id !== parsedId);
    saveData(data, true);
  }
  res.json(data);
});

app.post('/api/queue/:id/start', (req, res) => {
  const parsedId = parseInt(req.params.id, 10);
  const { timestamp, holdCurrent } = req.body || {};
  const data = readData();
  const now = timestamp || Date.now();
  if (!Array.isArray(data.queue)) data.queue = [];
  const idx = data.queue.findIndex(q => q.id === parsedId);
  if (idx === -1) return res.status(404).json({ error: 'Queued task not found' });

  const item = data.queue.splice(idx, 1)[0];
  if (data.active) {
    if (holdCurrent) parkActiveSession(data, now);
    else finalizeActiveSession(data, now);
  }

  let resolvedRate = Number(item.rate) > 0 ? Number(item.rate) : 0;
  if (!resolvedRate) {
    const proj = item.taskName.includes(':') ? item.taskName.split(':')[0].trim() : getBaseTaskName(item.taskName);
    const matchingLog = data.logs.find(l => {
      const lp = l.taskName.includes(':') ? l.taskName.split(':')[0].trim() : getBaseTaskName(l.taskName);
      return lp === proj && Number(l.rate) > 0;
    });
    if (matchingLog) resolvedRate = Number(matchingLog.rate);
  }

  const deadlineAt = Number(item.deadlineMins) > 0 ? Math.floor(now + Number(item.deadlineMins) * 60000) : 0;
  data.active = {
    workspace: item.workspace || data.settings?.activeWorkspace || 'default',
    taskName: item.taskName,
    startTime: now,
    pausedMs: 0,
    isPaused: false,
    pauseStart: null,
    priorDuration: 0,
    notes: '',
    limitMins: 0,
    deadlineAt,
    rate: resolvedRate,
    fxRate: getEffectiveSnapshotFx(data),
    id: now + 1,
    chainId: now + 1
  };
  saveData(data);
  res.json(data);
});

app.post('/api/checkpoint-report', (req, res) => {
  const { source, parkedId, taskName: reqTaskName, notes: reqNotes, keepRunning, timestamp } = req.body || {};
  const data = readData();
  const now = timestamp || Date.now();
  const activeWs = data.settings?.activeWorkspace || 'default';
  if (!Array.isArray(data.parked)) data.parked = [];

  let targetMeta = null;
  let newlyReportedMs = 0;

  if (source === 'active' && data.active) {
    const cleanTask = (typeof reqTaskName === 'string' && reqTaskName.trim()) ? reqTaskName.trim() : data.active.taskName;
    const cleanNotes = reqNotes !== undefined ? String(reqNotes) : (data.active.notes || '');
    const newHoldId = now + Math.floor(Math.random() * 900) + 10;
    const chainId = (Number.isSafeInteger(data.active.chainId) && data.active.chainId > 0)
      ? data.active.chainId
      : (Number.isSafeInteger(data.active.id) && data.active.id > 0 ? data.active.id : newHoldId);
    data.active.taskName = cleanTask;
    data.active.notes = cleanNotes;
    data.active.chainId = chainId;
    const liveMs = getElapsedMs(data.active, now);
    targetMeta = {
      id: newHoldId,
      chainId,
      workspace: data.active.workspace || activeWs,
      taskName: cleanTask,
      notes: cleanNotes,
      limitMins: Number(data.active.limitMins) > 0 ? Math.floor(Number(data.active.limitMins)) : 0,
      deadlineAt: Number(data.active.deadlineAt) > 0 ? Math.floor(Number(data.active.deadlineAt)) : 0,
      rate: Math.max(0, Number(data.active.rate) || 0),
      fxRate: Number(data.active.fxRate) > 0 ? Number(data.active.fxRate) : getEffectiveSnapshotFx(data)
    };
    if (liveMs >= 1000) {
      const beforeIds = new Set(data.logs.map(l => l.id));
      finalizeActiveSession(data, now, cleanNotes);
      data.logs.forEach(l => {
        if (!beforeIds.has(l.id)) {
          l.reported = true;
          l.chainId = chainId;
          newlyReportedMs += l.duration || 0;
        }
      });
    } else {
      data.active = null;
    }
    if (!keepRunning && (data.pomo.state === 'work' || data.pomo.state === 'nagWork')) {
      data.pomo.state = 'idle';
      data.pomo.endTime = 0;
    }
  } else if (source === 'parked') {
    const pid = parseInt(parkedId, 10);
    const idx = data.parked.findIndex(p => p.id === pid);
    if (idx === -1) return res.status(404).json({ error: 'On-hold task not found' });
    const item = data.parked.splice(idx, 1)[0];
    const resolvedId = item.id || (now + 11);
    const chainId = (Number.isSafeInteger(item.chainId) && item.chainId > 0) ? item.chainId : resolvedId;
    targetMeta = {
      id: resolvedId,
      chainId,
      workspace: item.workspace || activeWs,
      taskName: item.taskName,
      notes: item.notes || '',
      limitMins: Number(item.limitMins) > 0 ? Math.floor(Number(item.limitMins)) : 0,
      deadlineAt: Number(item.deadlineAt) > 0 ? Math.floor(Number(item.deadlineAt)) : 0,
      rate: Math.max(0, Number(item.rate) || 0),
      fxRate: Number(item.fxRate) > 0 ? Number(item.fxRate) : getEffectiveSnapshotFx(data)
    };
    if ((item.elapsedMs || 0) >= 1000) {
      const prevActive = data.active;
      const endTs = item.parkedAt || now;
      const startTs = Math.min(item.originalStartTime || endTs, endTs);
      const beforeIds = new Set(data.logs.map(l => l.id));
      data.active = {
        id: now + Math.floor(Math.random() * 900) + 20,
        chainId,
        workspace: targetMeta.workspace,
        taskName: targetMeta.taskName,
        startTime: endTs,
        originalStartTime: startTs,
        pausedMs: 0,
        isPaused: false,
        pauseStart: null,
        priorDuration: item.elapsedMs,
        notes: targetMeta.notes,
        limitMins: targetMeta.limitMins,
        deadlineAt: targetMeta.deadlineAt,
        rate: targetMeta.rate,
        fxRate: targetMeta.fxRate
      };
      finalizeActiveSession(data, endTs);
      data.active = prevActive;
      data.logs.forEach(l => {
        if (!beforeIds.has(l.id)) {
          l.reported = true;
          l.chainId = chainId;
          newlyReportedMs += l.duration || 0;
        }
      });
      data.logs.sort((a, b) => b.endTime - a.endTime);
    }
  } else if (source === 'task' && typeof reqTaskName === 'string' && reqTaskName.trim()) {
    const cleanTask = reqTaskName.trim();
    const matchingUnrep = data.logs.filter(
      l => !l.reported && l.taskName === cleanTask && (l.workspace || 'default') === activeWs
    );
    const latestRef = matchingUnrep[0] || data.logs.find(l => l.taskName === cleanTask && (l.workspace || 'default') === activeWs);
    const newHoldId = now + Math.floor(Math.random() * 900) + 30;
    const existingChain = matchingUnrep.find(l => Number.isSafeInteger(l.chainId) && l.chainId > 0)?.chainId;
    const chainId = existingChain || newHoldId;
    const dlPool = matchingUnrep.length > 0 ? matchingUnrep : (latestRef && Number(latestRef.deadlineAt) > now ? [latestRef] : []);
    const maxDl = Math.max(0, ...dlPool.map(l => Number(l.deadlineAt) || 0));
    const maxLim = Math.max(0, ...matchingUnrep.map(l => Number(l.limitMins) || 0));
    targetMeta = {
      id: newHoldId,
      chainId,
      workspace: activeWs,
      taskName: cleanTask,
      notes: latestRef?.notes || '',
      limitMins: maxLim,
      deadlineAt: maxDl,
      rate: Math.max(0, Number(latestRef?.rate) || 0),
      fxRate: Number(latestRef?.fxRate) > 0 ? Number(latestRef.fxRate) : getEffectiveSnapshotFx(data)
    };
    matchingUnrep.forEach(l => {
      l.reported = true;
      l.chainId = chainId;
      newlyReportedMs += l.duration || 0;
    });
  } else {
    return res.status(400).json({ error: 'Invalid checkpoint target' });
  }

  // Mark any other unreported logs belonging to THIS exact chainId as reported
  data.logs.forEach(l => {
    if (!l.reported && Number(l.chainId) === targetMeta.chainId) {
      l.reported = true;
      newlyReportedMs += l.duration || 0;
    }
  });

  if (keepRunning && !data.active) {
    data.active = {
      workspace: targetMeta.workspace,
      taskName: targetMeta.taskName,
      startTime: now,
      pausedMs: 0,
      isPaused: false,
      pauseStart: null,
      priorDuration: 0,
      notes: targetMeta.notes,
      limitMins: targetMeta.limitMins,
      deadlineAt: targetMeta.deadlineAt,
      rate: targetMeta.rate,
      fxRate: targetMeta.fxRate,
      id: targetMeta.id,
      chainId: targetMeta.chainId
    };
  } else {
    const alreadyActiveSame = data.active && Number(data.active.chainId) === targetMeta.chainId;
    const existingParked = data.parked.find(p => Number(p.chainId) === targetMeta.chainId);
    if (!alreadyActiveSame && !existingParked) {
      data.parked.unshift({
        id: targetMeta.id,
        chainId: targetMeta.chainId,
        workspace: targetMeta.workspace,
        taskName: targetMeta.taskName,
        originalStartTime: now,
        parkedAt: now,
        elapsedMs: 0,
        notes: targetMeta.notes,
        limitMins: targetMeta.limitMins,
        deadlineAt: targetMeta.deadlineAt,
        rate: targetMeta.rate,
        fxRate: targetMeta.fxRate
      });
    }
  }

  saveData(data);
  res.json({ ...data, _checkpointReportedMs: newlyReportedMs });
});

app.post('/api/park', (req, res) => {
  const { timestamp, notes, taskName } = req.body || {};
  const data = readData();
  if (!data.active) return res.status(400).json({ error: 'No active task to put on hold' });
  const now = timestamp || Date.now();
  parkActiveSession(data, now, notes, taskName);
  if (data.pomo.state === 'work' || data.pomo.state === 'nagWork') {
    data.pomo.state = 'idle';
    data.pomo.endTime = 0;
  }
  saveData(data);
  res.json(data);
});

app.post('/api/unpark', (req, res) => {
  const { id, timestamp, notes, taskName } = req.body || {};
  const parsedId = parseInt(id, 10);
  const data = readData();
  const now = timestamp || Date.now();
  if (!Array.isArray(data.parked)) data.parked = [];
  const idx = data.parked.findIndex(p => p.id === parsedId);
  if (idx === -1) return res.status(404).json({ error: 'Parked task not found' });

  const item = data.parked.splice(idx, 1)[0];
  // If another task is currently active, swap it cleanly onto On Hold so nothing is lost
  if (data.active) {
    parkActiveSession(data, now, notes, taskName);
  }

  data.active = {
    workspace: item.workspace || data.settings?.activeWorkspace || 'default',
    taskName: item.taskName,
    startTime: now,
    pausedMs: 0,
    isPaused: false,
    pauseStart: null,
    priorDuration: item.elapsedMs || 0,
    originalStartTime: item.originalStartTime || now,
    notes: item.notes || '',
    limitMins: Number(item.limitMins) > 0 ? item.limitMins : 0,
    deadlineAt: Number(item.deadlineAt) > 0 ? Math.floor(item.deadlineAt) : 0,
    rate: Math.max(0, Number(item.rate) || 0),
    fxRate: Number(item.fxRate) > 0 ? Number(item.fxRate) : getEffectiveSnapshotFx(data),
    id: item.id || now,
    chainId: (Number.isSafeInteger(item.chainId) && item.chainId > 0) ? item.chainId : (item.id || now)
  };
  saveData(data);
  res.json(data);
});

app.post('/api/parked/:id/complete', (req, res) => {
  const parsedId = parseInt(req.params.id, 10);
  const data = readData();
  const now = req.body?.timestamp || Date.now();
  if (!Array.isArray(data.parked)) data.parked = [];
  const idx = data.parked.findIndex(p => p.id === parsedId);
  if (idx === -1) return res.status(404).json({ error: 'Parked task not found' });

  const item = data.parked.splice(idx, 1)[0];
  const prevActive = data.active;
  const endTs = item.parkedAt || now;
  const startTs = Math.min(item.originalStartTime || endTs, endTs);
  data.active = {
    id: item.id || endTs,
    chainId: (Number.isSafeInteger(item.chainId) && item.chainId > 0) ? item.chainId : (item.id || endTs),
    workspace: item.workspace || data.settings?.activeWorkspace || 'default',
    taskName: item.taskName,
    startTime: endTs,
    originalStartTime: startTs,
    pausedMs: 0,
    isPaused: false,
    pauseStart: null,
    priorDuration: Math.max(0, Number(item.elapsedMs) || 0),
    notes: item.notes || '',
    limitMins: Number(item.limitMins) > 0 ? item.limitMins : 0,
    deadlineAt: Number(item.deadlineAt) > 0 ? Math.floor(item.deadlineAt) : 0,
    rate: Math.max(0, Number(item.rate) || 0),
    fxRate: Number(item.fxRate) > 0 ? Number(item.fxRate) : getEffectiveSnapshotFx(data)
  };
  finalizeActiveSession(data, endTs);
  data.active = prevActive;
  data.logs.sort((a, b) => b.endTime - a.endTime);
  saveData(data);
  res.json(data);
});

app.post('/api/parked/:id/discard', (req, res) => {
  const parsedId = parseInt(req.params.id, 10);
  const data = readData();
  if (!Array.isArray(data.parked)) data.parked = [];
  data.parked = data.parked.filter(p => p.id !== parsedId);
  saveData(data, true);
  res.json(data);
});

app.post('/api/parked/restore', (req, res) => {
  const data = readData();
  const item = req.body?.item;
  if (item && typeof item === 'object' && item.taskName) {
    if (!Array.isArray(data.parked)) data.parked = [];
    data.parked = data.parked.filter(p => p.id !== item.id);
    data.parked.unshift(item);
    saveData(data, true);
  }
  res.json(data);
});

app.post('/api/continue', (req, res) => {
  const { logId, timestamp } = req.body || {};
  const parsedId = parseInt(logId, 10);
  const data = readData();
  const now = timestamp || Date.now();

  const log = data.logs.find(l => l.id === parsedId);
  if (!log) return res.status(404).json({ error: 'Session not found' });

  if (data.active) {
    if (req.body?.holdCurrent) parkActiveSession(data, now);
    else finalizeActiveSession(data, now);
  }

  const isFromToday = isSameLocalDay(log.startTime, now) && isSameLocalDay(log.endTime, now);
  const canMergeIntoTodayUnrep = isFromToday && !log.reported;
  const savedLimit = Number(log.limitMins) > 0 ? Math.floor(Number(log.limitMins)) : 0;
  const savedDeadline = (Number(log.deadlineAt) > 0 && (isFromToday || Number(log.deadlineAt) > now))
    ? Math.floor(Number(log.deadlineAt))
    : 0;

  const resolvedChainId = (Number.isSafeInteger(log.chainId) && log.chainId > 0) ? log.chainId : log.id;
  log.chainId = resolvedChainId;

  if (canMergeIntoTodayUnrep) {
    data.logs = data.logs.filter(l => l.id !== parsedId);
    data.active = {
      workspace: log.workspace || data.settings?.activeWorkspace || 'default',
      taskName: log.taskName,
      startTime: now,
      pausedMs: 0,
      isPaused: false,
      pauseStart: null,
      priorDuration: log.duration || 0,
      originalStartTime: log.originalStartTime || log.startTime,
      notes: log.notes || '',
      limitMins: savedLimit,
      deadlineAt: savedDeadline,
      rate: Number(log.rate) || 0,
      fxRate: Number(log.fxRate) > 0 ? Number(log.fxRate) : getEffectiveSnapshotFx(data),
      id: log.id,
      chainId: resolvedChainId
    };
  } else {
    data.active = {
      workspace: log.workspace || data.settings?.activeWorkspace || 'default',
      taskName: log.taskName,
      startTime: now,
      pausedMs: 0,
      isPaused: false,
      pauseStart: null,
      priorDuration: 0,
      notes: log.notes || '',
      limitMins: savedLimit,
      deadlineAt: Number(log.deadlineAt) > now ? Math.floor(Number(log.deadlineAt)) : 0,
      rate: Number(log.rate) || 0,
      fxRate: getEffectiveSnapshotFx(data),
      id: now + 1,
      chainId: resolvedChainId
    };
  }

  saveData(data);
  res.json(data);
});

app.post('/api/pause', (req, res) => {
  const { timestamp, notes, taskName } = req.body || {};
  const data = readData();
  if (!data.active) return res.status(400).json({ error: 'No timer running' });
  if (data.active.isPaused) return res.status(400).json({ error: 'Timer already paused' });
  data.active.isPaused = true;
  data.active.pauseStart = timestamp || Date.now();
  if (notes !== undefined) data.active.notes = notes;
  if (typeof taskName === 'string' && taskName.trim()) data.active.taskName = taskName.trim();
  saveData(data, true);
  res.json(data);
});

app.post('/api/resume', (req, res) => {
  const { timestamp, notes, taskName } = req.body || {};
  const data = readData();
  if (!data.active) return res.status(400).json({ error: 'No timer running' });
  if (!data.active.isPaused) return res.status(400).json({ error: 'Timer is not paused' });
  const now = timestamp || Date.now();
  data.active.pausedMs = (data.active.pausedMs || 0) + Math.max(0, now - data.active.pauseStart);
  data.active.isPaused = false;
  data.active.pauseStart = null;
  if (notes !== undefined) data.active.notes = notes;
  if (typeof taskName === 'string' && taskName.trim()) data.active.taskName = taskName.trim();
  saveData(data, true);
  res.json(data);
});

app.post('/api/stop', (req, res) => {
  const { timestamp, notes, taskName } = req.body || {};
  const data = readData();
  if (!data.active) return res.status(400).json({ error: 'No timer running' });
  if (typeof taskName === 'string' && taskName.trim()) data.active.taskName = taskName.trim();
  const endTime = timestamp || Date.now();
  finalizeActiveSession(data, endTime, notes);
  if (data.pomo.state === 'work' || data.pomo.state === 'nagWork') {
    data.pomo.state = 'idle';
    data.pomo.endTime = 0;
  }
  saveData(data);
  res.json(data);
});

app.post('/api/adjust', (req, res) => {
  const data = readData();
  if (!data.active) return res.status(400).json({ error: 'No timer running' });
  const now = req.body.timestamp || Date.now();
  const deltaMs = Number(req.body.deltaMs) || 0;
  const currentElapsed = getElapsedMs(data.active, now);
  const effectiveDelta = Math.max(-currentElapsed, deltaMs);
  data.active.priorDuration = (data.active.priorDuration || 0) + effectiveDelta;
  saveData(data, true);
  res.json(data);
});

app.post('/api/logs/manual', (req, res) => {
  const data = readData();
  const body = req.body || {};

  if (Array.isArray(body.logs)) {
    const activeWs = data.settings?.activeWorkspace || 'default';
    const stamped = body.logs.map(l => ({ ...l, workspace: (l && typeof l.workspace === 'string' && l.workspace.trim()) ? l.workspace.trim() : activeWs }));
    const incomingIds = new Set(stamped.map(l => l.id));
    data.logs = data.logs.filter(l => !incomingIds.has(l.id));
    data.logs.push(...stamped);
    data.logs.sort((a, b) => b.endTime - a.endTime);
    saveData(data);
    return res.json(data);
  }

  const duration = Math.max(0, Number(body.duration) || 0);
  const endTime = Number(body.endTime) || Date.now();
  const startTime = Number(body.startTime) || endTime - duration;
  const id = Number.isSafeInteger(body.id) ? body.id : Date.now();
  const dayKey = todayDateStr(startTime);
  const fxRate = Number(body.fxRate) > 0
    ? Number(body.fxRate)
    : (Number(data.fxHistory?.[dayKey]) > 0 ? Number(data.fxHistory[dayKey]) : getEffectiveSnapshotFx(data));

  data.logs = data.logs.filter(l => l.id !== id);
  const logWorkspace = (typeof body.workspace === 'string' && body.workspace.trim())
    ? body.workspace.trim()
    : (data.settings?.activeWorkspace || 'default');
  data.logs.push({
    id,
    taskName: body.taskName && String(body.taskName).trim() ? String(body.taskName).trim() : 'Manual Task',
    startTime,
    endTime,
    duration,
    notes: typeof body.notes === 'string' ? body.notes : '',
    rate: Math.max(0, Number(body.rate) || 0),
    fxRate,
    reported: Boolean(body.reported),
    workspace: logWorkspace
  });
  data.logs.sort((a, b) => b.endTime - a.endTime);
  saveData(data);
  res.json(data);
});

app.post('/api/logs/replace', (req, res) => {
  const data = readData();
  if (req.body && Array.isArray(req.body.logs)) {
    data.logs = req.body.logs;
    data.logs.sort((a, b) => b.endTime - a.endTime);
    saveData(data);
  }
  res.json(data);
});

app.post('/api/rename', (req, res) => {
  const data = readData();
  const { mode, oldName, newName } = req.body || {};
  const cleanNew = String(newName || '').trim();
  if (!oldName || !cleanNew) return res.status(400).json({ error: 'Name required' });

  if (mode === 'project') {
    data.logs.forEach(l => {
      const taskStr = String(l.taskName || '');
      if (taskStr.includes(':')) {
        const proj = taskStr.split(':')[0].trim();
        const sub = taskStr.substring(taskStr.indexOf(':') + 1).trim();
        if (proj === oldName) l.taskName = sub ? `${cleanNew}: ${sub}` : cleanNew;
      } else {
        const proj = getBaseTaskName(taskStr);
        if (proj === oldName) l.taskName = taskStr === oldName ? cleanNew : `${cleanNew}: ${taskStr}`;
      }
    });
    (data.parked || []).forEach(p => {
      const taskStr = String(p.taskName || '');
      if (taskStr.includes(':')) {
        const proj = taskStr.split(':')[0].trim();
        const sub = taskStr.substring(taskStr.indexOf(':') + 1).trim();
        if (proj === oldName) p.taskName = sub ? `${cleanNew}: ${sub}` : cleanNew;
      } else {
        const proj = getBaseTaskName(taskStr);
        if (proj === oldName) p.taskName = taskStr === oldName ? cleanNew : `${cleanNew}: ${taskStr}`;
      }
    });
    (data.queue || []).forEach(q => {
      const taskStr = String(q.taskName || '');
      if (taskStr.includes(':')) {
        const proj = taskStr.split(':')[0].trim();
        const sub = taskStr.substring(taskStr.indexOf(':') + 1).trim();
        if (proj === oldName) q.taskName = sub ? `${cleanNew}: ${sub}` : cleanNew;
      } else {
        const proj = getBaseTaskName(taskStr);
        if (proj === oldName) q.taskName = taskStr === oldName ? cleanNew : `${cleanNew}: ${taskStr}`;
      }
    });
    if (data.settings?.projectBudgets && oldName !== cleanNew) {
      const activeWs = data.settings?.activeWorkspace || 'default';
      const oldKey = `${activeWs}::${oldName}`;
      const newKey = `${activeWs}::${cleanNew}`;
      if (data.settings.projectBudgets[oldKey]) {
        if (!data.settings.projectBudgets[newKey]) {
          data.settings.projectBudgets[newKey] = data.settings.projectBudgets[oldKey];
        }
        delete data.settings.projectBudgets[oldKey];
      }
    }
  } else if (mode === 'task') {
    data.logs.forEach(l => {
      if (l.taskName === oldName) l.taskName = cleanNew;
    });
    (data.parked || []).forEach(p => {
      if (p.taskName === oldName) p.taskName = cleanNew;
    });
    (data.queue || []).forEach(q => {
      if (q.taskName === oldName) q.taskName = cleanNew;
    });
  }
  saveData(data);
  res.json(data);
});

app.post('/api/merge-task-sessions', (req, res) => {
  const data = readData();
  const { taskName, reported } = req.body || {};
  const targetReported = Boolean(reported);

  const matching = [];
  const others = [];
  const activeWs = data.settings?.activeWorkspace || 'default';
  data.logs.forEach(l => {
    if (l.taskName === taskName && Boolean(l.reported) === targetReported && (l.workspace || 'default') === activeWs) matching.push(l);
    else others.push(l);
  });
  if (matching.length < 2) return res.json(data);

  const byDay = {};
  matching.forEach(l => {
    const d = new Date(l.startTime);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (!byDay[key]) byDay[key] = [];
    byDay[key].push(l);
  });

  const mergedLogs = [];
  Object.values(byDay).forEach(daySessions => {
    if (daySessions.length === 1) {
      mergedLogs.push(daySessions[0]);
    } else {
      daySessions.sort((a, b) => a.startTime - b.startTime);
      const totalDuration = daySessions.reduce((s, x) => s + x.duration, 0);
      const minStart = daySessions[0].startTime;
      const maxEnd = Math.max(...daySessions.map(x => x.endTime));
      const combinedNotes = Array.from(new Set(daySessions.map(x => (x.notes || '').trim()).filter(Boolean))).join('; ');
      const lastSess = daySessions[daySessions.length - 1];
      const maxDeadline = Math.max(0, ...daySessions.map(x => Number(x.deadlineAt) || 0));
      const maxLimit = Math.max(0, ...daySessions.map(x => Number(x.limitMins) || 0));
      mergedLogs.push({
        id: lastSess.id,
        taskName,
        startTime: minStart,
        endTime: maxEnd,
        duration: totalDuration,
        notes: combinedNotes,
        rate: Number(lastSess.rate) || 0,
        fxRate: Number(lastSess.fxRate) || getEffectiveSnapshotFx(data),
        reported: targetReported,
        workspace: lastSess.workspace || activeWs,
        ...(maxDeadline > 0 ? { deadlineAt: maxDeadline } : {}),
        ...(maxLimit > 0 ? { limitMins: maxLimit } : {})
      });
    }
  });

  data.logs = [...others, ...mergedLogs].sort((a, b) => b.endTime - a.endTime);
  saveData(data);
  res.json(data);
});

app.put('/api/logs/:id', (req, res) => {
  const data = readData();
  const id = parseInt(req.params.id, 10);
  const log = data.logs.find(l => l.id === id);
  if (!log) return res.status(404).json({ error: 'Session not found' });

  const { taskName, duration, notes, startTime, endTime, reported, rate } = req.body || {};
  if (typeof rate === 'number' && !isNaN(rate) && rate >= 0) log.rate = rate;
  if (typeof taskName === 'string' && taskName.trim()) log.taskName = taskName.trim();
  if (typeof notes === 'string') log.notes = notes;
  if (typeof reported === 'boolean') log.reported = reported;
  if (typeof startTime === 'number' && !isNaN(startTime)) log.startTime = startTime;
  if (typeof duration === 'number' && !isNaN(duration) && duration >= 0) {
    log.duration = duration;
    log.endTime = typeof endTime === 'number' && !isNaN(endTime) ? endTime : log.startTime + duration;
  } else if (typeof endTime === 'number' && !isNaN(endTime)) {
    log.endTime = endTime;
  }

  saveData(data);
  res.json(data);
});

app.post('/api/logs/:id/split', (req, res) => {
  const data = readData();
  const id = parseInt(req.params.id, 10);
  const log = data.logs.find(l => l.id === id);
  if (!log) return res.status(404).json({ error: 'Session not found' });

  const splitMs = Math.max(60000, Number(req.body.splitMs) || 0);
  if (splitMs >= log.duration) {
    return res.status(400).json({ error: 'Split duration must be less than session duration' });
  }

  const newTaskName =
    req.body.newTaskName && String(req.body.newTaskName).trim()
      ? String(req.body.newTaskName).trim()
      : log.taskName;
  const newNotes = typeof req.body.newNotes === 'string' ? req.body.newNotes.trim() : '';

  const originalEndTime = log.endTime;
  const splitPoint = originalEndTime - splitMs;
  log.duration -= splitMs;
  log.endTime = splitPoint;

  data.logs.unshift({
    id: Date.now(),
    taskName: newTaskName,
    startTime: splitPoint,
    endTime: originalEndTime,
    duration: splitMs,
    notes: newNotes,
    rate: Number(log.rate) || 0,
    fxRate: Number(log.fxRate) || getEffectiveSnapshotFx(data),
    reported: false,
    workspace: log.workspace || data.settings?.activeWorkspace || 'default'
  });

  data.logs.sort((a, b) => b.endTime - a.endTime);
  saveData(data);
  res.json(data);
});

app.delete('/api/logs/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const data = readData();
  data.logs = data.logs.filter(log => log.id !== id);
  saveData(data);
  res.json(data);
});

app.post('/api/logs/:id/report', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const data = readData();
  const log = data.logs.find(l => l.id === id);
  if (!log) return res.status(404).json({ error: 'Session not found' });
  log.reported = req.body && typeof req.body.reported === 'boolean' ? req.body.reported : !log.reported;
  saveData(data);
  res.json(data);
});

app.post('/api/report-task', (req, res) => {
  const { taskName, projectName, reported } = req.body || {};
  const targetState = typeof reported === 'boolean' ? reported : true;
  const data = readData();
  const activeWs = data.settings?.activeWorkspace || 'default';
  const multiWs = (data.settings?.workspaces || []).length > 1;
  data.logs.forEach(l => {
    if (multiWs && (l.workspace || 'default') !== activeWs) return;
    if (projectName) {
      const taskStr = String(l.taskName || '');
      const proj = taskStr.includes(':') ? taskStr.split(':')[0].trim() : getBaseTaskName(taskStr);
      if (proj === projectName) l.reported = targetState;
    } else if (l.taskName === taskName) {
      l.reported = targetState;
    }
  });
  saveData(data);
  res.json(data);
});

app.delete('/api/projects/:taskName', (req, res) => {
  const baseName = decodeURIComponent(req.params.taskName);
  const reportedFilter = req.query.reported;
  const data = readData();
  data.logs = data.logs.filter(log => {
    const taskStr = String(log.taskName || '');
    const projName = taskStr.includes(':') ? taskStr.split(':')[0].trim() : getBaseTaskName(taskStr);
    if (projName !== baseName) return true;
    if (reportedFilter === 'true') return !log.reported;
    if (reportedFilter === 'false') return log.reported;
    return false;
  });
  saveData(data);
  res.json(data);
});

app.get('/api/wallpaper', (req, res) => {
  if (!fs.existsSync(CUSTOM_WALLPAPER_FILE)) {
    return res.status(404).end();
  }
  const cfg = loadRuntimeConfig();
  const mime = cfg.wallpaperMime || 'image/jpeg';
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.sendFile(CUSTOM_WALLPAPER_FILE);
});

app.post('/api/wallpaper', (req, res) => {
  try {
    const dataUrl = String(req.body?.dataUrl || '');
    const m = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/);
    if (!m) {
      return res.status(400).json({ error: 'Please upload a PNG, JPG, WebP, or GIF image' });
    }
    const mime = m[1] === 'image/jpg' ? 'image/jpeg' : m[1];
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length < 32 || buf.length > 10 * 1024 * 1024) {
      return res.status(400).json({ error: 'Wallpaper image must be under 10 MB' });
    }
    fs.writeFileSync(CUSTOM_WALLPAPER_FILE, buf);
    saveRuntimeConfig({ wallpaperMime: mime });
    const data = readData();
    data.settings.wallpaper = 'custom';
    data.settings.wallpaperRev = Date.now();
    saveData(data, true);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to save wallpaper' });
  }
});

app.get('/api/backup', (req, res) => {
  if (!fs.existsSync(DB_FILE)) saveData(emptyState());
  res.download(DB_FILE, `work-tracker-backup-${todayDateStr()}.json`);
});

app.post('/api/backup/encrypted', (req, res) => {
  try {
    const pwd = String(req.body?.password || '');
    const data = readData();
    const envelope = encryptPayload(data, pwd);
    const filename = `work-tracker-encrypted-${todayDateStr()}.wtbak`;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(JSON.stringify(envelope, null, 2));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

function listSavedSnapshots(limit = 12) {
  try {
    const bDir = getBackupDir();
    if (!fs.existsSync(bDir)) return [];
    return fs
      .readdirSync(bDir)
      .filter(f => (f.startsWith('db_backup_') || f.startsWith('pre_restore_')) && (f.endsWith('.json') || f.endsWith('.wtbak')))
      .map(name => {
        const st = fs.statSync(path.join(bDir, name));
        return {
          name,
          sizeBytes: st.size,
          mtimeMs: Math.floor(st.mtimeMs),
          encrypted: name.endsWith('.wtbak')
        };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))
      .slice(0, limit);
  } catch (e) {
    return [];
  }
}

app.get('/api/backup/config', (req, res) => {
  const cfg = loadRuntimeConfig();
  const envDir = Boolean(process.env.WT_BACKUP_DIR);
  const envPwd = Boolean(process.env.WT_BACKUP_PASSWORD);
  res.json({
    dataDir: path.dirname(DB_FILE),
    dbFile: DB_FILE,
    backupDir: getBackupDir(),
    customBackupDir: cfg.backupDir || '',
    protectedOutsideAppDir: isProtectedOutsideAppDir(DB_FILE),
    portableMode: IS_PORTABLE_MODE,
    autoEncrypt: getAutoBackupPassword().length >= 8,
    managedByEnv: { backupDir: envDir, backupPassword: envPwd },
    recoveryInfo: lastRecoveryInfo,
    snapshots: listSavedSnapshots(10)
  });
});

app.get('/api/backup/list', (req, res) => {
  res.json({ ok: true, backupDir: getBackupDir(), snapshots: listSavedSnapshots(20) });
});

app.get('/api/backup/file/:name', (req, res) => {
  const rawName = String(req.params.name || '');
  const safeName = path.basename(rawName);
  if (!safeName || safeName !== rawName || !/^[A-Za-z0-9._-]+\.(json|wtbak)$/.test(safeName)) {
    return res.status(400).json({ error: 'Invalid snapshot filename' });
  }
  const fullPath = path.join(getBackupDir(), safeName);
  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'Snapshot not found' });
  }
  res.download(fullPath, safeName);
});

app.post('/api/backup/restore-local', (req, res) => {
  try {
    const rawName = String(req.body?.name || '');
    const safeName = path.basename(rawName);
    if (!safeName || safeName !== rawName || !/^[A-Za-z0-9._-]+\.(json|wtbak)$/.test(safeName)) {
      return res.status(400).json({ error: 'Invalid snapshot filename' });
    }
    const fullPath = path.join(getBackupDir(), safeName);
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ error: 'Snapshot file not found' });
    }
    const parsedFile = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    let incoming = parsedFile;
    if (safeName.endsWith('.wtbak') || (parsedFile && parsedFile.format === 'wtbak')) {
      const suppliedPwd = String(req.body?.password || '') || getAutoBackupPassword();
      if (!suppliedPwd) {
        return res.status(400).json({ error: 'Password required to decrypt this .wtbak snapshot', needsPassword: true });
      }
      incoming = decryptPayload(parsedFile, suppliedPwd);
    }
    if (!incoming || !Array.isArray(incoming.logs)) {
      return res.status(400).json({ error: 'Invalid snapshot: missing logs array' });
    }
    try {
      const cur = readData();
      if (cur.logs && cur.logs.length > 0 && !safeName.startsWith('pre_restore_')) {
        writeBackupSnapshot(cur, 'pre_restore', `${todayDateStr()}_${Date.now()}`);
      }
    } catch (e) {}
    const migrated = normalizeState(incoming);
    dbReadBlockedByCorruption = false;
    saveData(migrated);
    res.json(readData());
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to restore snapshot' });
  }
});

app.post('/api/backup/config', (req, res) => {
  try {
    const patch = {};
    if (typeof req.body?.backupDir === 'string') {
      const dir = req.body.backupDir.trim();
      if (dir) fs.mkdirSync(path.resolve(dir), { recursive: true });
      patch.backupDir = dir;
    }
    if (req.body?.clearPassword === true) {
      patch.backupPassword = '';
    } else if (typeof req.body?.backupPassword === 'string' && req.body.backupPassword.length > 0) {
      if (req.body.backupPassword.length < 8) {
        return res.status(400).json({ error: 'Auto-encryption password must be at least 8 characters' });
      }
      patch.backupPassword = req.body.backupPassword;
    }
    saveRuntimeConfig(patch);
    res.json({
      ok: true,
      backupDir: getBackupDir(),
      autoEncrypt: getAutoBackupPassword().length >= 8
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/backup/now', (req, res) => {
  try {
    const stamp = `${todayDateStr()}_${String(Date.now()).slice(-6)}`;
    const result = writeBackupSnapshot(readData(), 'db_backup', stamp);
    res.json({ ok: true, file: path.basename(result.path), dir: path.dirname(result.path), encrypted: result.encrypted });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/restore', (req, res) => {
  try {
    let incoming = req.body;
    if (incoming && incoming.wtbak) {
      const envObj = typeof incoming.wtbak === 'string' ? JSON.parse(incoming.wtbak) : incoming.wtbak;
      incoming = decryptPayload(envObj, incoming.password);
    } else if (incoming && incoming.format === 'wtbak') {
      return res.status(400).json({ error: 'Password required to decrypt .wtbak file' });
    }
    if (!incoming || !Array.isArray(incoming.logs)) {
      return res.status(400).json({ error: 'Invalid backup file: missing logs array' });
    }
    // Safety snapshot of current DB before overwriting
    try {
      const cur = readData();
      if (cur.logs && cur.logs.length > 0) {
        writeBackupSnapshot(cur, 'pre_restore', `${todayDateStr()}_${Date.now()}`);
      }
    } catch (e) {}
    const migrated = normalizeState(incoming);
    saveData(migrated);
    res.json(readData());
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to restore backup' });
  }
});

function csvEscape(field) {
  const str = String(field ?? '');
  if (/[",\n\r]/.test(str)) return '"' + str.replace(/"/g, '""') + '"';
  return str;
}

app.get('/api/export.csv', (req, res) => {
  const data = readData();
  const { search, filter, workspace } = req.query;
  const wsMap = {};
  (data.settings?.workspaces || []).forEach(w => { wsMap[w.id] = w.name; });

  const filteredLogs = data.logs.filter(l => {
    if (workspace && (l.workspace || 'default') !== workspace) return false;
    const taskStr = String(l.taskName || '');
    const projName = taskStr.includes(':') ? taskStr.split(':')[0].trim() : getBaseTaskName(taskStr);
    if (search) {
      const q = search.toLowerCase();
      const notesStr = String(l.notes || '').toLowerCase();
      if (!taskStr.toLowerCase().includes(q) && !projName.toLowerCase().includes(q) && !notesStr.includes(q)) return false;
    }
    if (filter === 'unreported' && l.reported) return false;
    if (filter === 'reported' && !l.reported) return false;
    if (filter === 'today') {
      const logDate = new Date(l.endTime);
      const today = new Date();
      if (logDate.getDate() !== today.getDate() || logDate.getMonth() !== today.getMonth() || logDate.getFullYear() !== today.getFullYear()) return false;
    }
    return true;
  });

  const sorted = [...filteredLogs].sort((a, b) => a.startTime - b.startTime);
  const rows = [['Workspace', 'Project', 'Task Name', 'Notes', 'Start Time', 'End Time', 'Duration (HH:MM:SS)', 'Rate ($/hr)', 'FX Rate (Local/$)', 'Reported']];
  sorted.forEach(log => {
    const taskStr = String(log.taskName || '');
    const projName = taskStr.includes(':') ? taskStr.split(':')[0].trim() : getBaseTaskName(taskStr);
    const subTask = taskStr.includes(':') ? taskStr.substring(projName.length + 1).trim() : taskStr;
    const wsId = log.workspace || 'default';
    rows.push([
      wsMap[wsId] || wsId,
      projName,
      subTask,
      log.notes || '',
      new Date(log.startTime).toLocaleString(),
      new Date(log.endTime).toLocaleString(),
      formatHMSServer(log.duration),
      log.rate || 0,
      log.fxRate || '',
      log.reported ? 'Yes' : 'No'
    ]);
  });

  const csv = rows.map(r => r.map(csvEscape).join(',')).join('\r\n');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="work-log.csv"');
  res.send(csv);
});

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192" width="192" height="192">
  <rect width="192" height="192" rx="42" fill="#090d13"/>
  <circle cx="96" cy="102" r="56" fill="none" stroke="#2f81f7" stroke-width="12"/>
  <path d="M96 72v32l22 14" fill="none" stroke="#2ea043" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M76 30h40" stroke="#8b949e" stroke-width="10" stroke-linecap="round"/>
</svg>`;

app.get(['/icon.svg', '/icon-192.png'], (req, res) => {
  res.set('Content-Type', 'image/svg+xml');
  res.set('Cache-Control', 'public, max-age=86400');
  res.send(ICON_SVG);
});

app.get('/manifest.json', (req, res) => {
  res.json({
    name: 'Work Tracker',
    short_name: 'Tracker',
    start_url: '/',
    display: 'standalone',
    background_color: '#090d13',
    theme_color: '#090d13',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }]
  });
});

app.get('/sw.js', (req, res) => {
  res.set('Content-Type', 'application/javascript');
  res.set('Cache-Control', 'no-store');
  res.send(`
    const CACHE = 'work-tracker-shell-v52';
    self.addEventListener('install', event => {
      event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(['/', '/style.css?v=52', '/app.js?v=52'])));
      self.skipWaiting();
    });
    self.addEventListener('activate', event => {
      event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))));
      self.clients.claim();
    });
    self.addEventListener('fetch', event => {
      const url = new URL(event.request.url);
      if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
      event.respondWith(
        fetch(event.request, { cache: 'no-cache' })
          .then(response => {
            const copy = response.clone();
            caches.open(CACHE).then(cache => cache.put(event.request, copy));
            return response;
          })
          .catch(() => caches.match(event.request))
      );
    });
  `);
});

const httpServer = app.listen(PORT, HOST, () => {
  console.log(`Work Tracker v${APP_VERSION} running on http://${HOST}:${PORT} (Data: ${path.dirname(DB_FILE)})`);
});

function gracefulFlushAndExit() {
  try {
    if (cachedState && !dbReadBlockedByCorruption) {
      writeJsonAtomic(DB_FILE, cachedState, true);
    }
  } catch (e) {}
  try { httpServer.close(); } catch (e) {}
  process.exit(0);
}

process.on('SIGINT', gracefulFlushAndExit);
process.on('SIGTERM', gracefulFlushAndExit);
