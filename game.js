import { AudioEngine } from "./audio.js";
import { AssetSystem } from "./systems/asset-system.js";

const canvas = document.getElementById("gameCanvas");
const ctx = canvas.getContext("2d");
const app = document.getElementById("app");
const hudEl = document.querySelector(".hud");

const scoreValue = document.getElementById("scoreValue");
const comboValue = document.getElementById("comboValue");
const bestValue = document.getElementById("bestValue");
const livesEl = document.getElementById("lives");
const scorePopupLayer = document.createElement("div");
scorePopupLayer.className = "score-popups";
app.append(scorePopupLayer);
const comboPopupLayer = document.createElement("div");
comboPopupLayer.className = "combo-popups";
app.append(comboPopupLayer);
const bossPopupLayer = document.createElement("div");
bossPopupLayer.className = "boss-popups";
app.append(bossPopupLayer);
let activeScorePopups = 0;
let activeComboPopups = 0;
let comboPopupEl = null;
let comboPopupAnim = null;
const scorePopupPool = [];
const scorePopupBusy = new Set();
const lifeHeartNodes = [];

const startScreen = document.getElementById("startScreen");
const gameOverScreen = document.getElementById("gameOverScreen");
const startButton = document.getElementById("startButton");
const restartButton = document.getElementById("restartButton");
const finalScore = document.getElementById("finalScore");
const finalBest = document.getElementById("finalBest");
const startBest = document.getElementById("startBest");
const loadingScreen = document.getElementById("loadingScreen");
const loadingStatus = document.getElementById("loadingStatus");

const LEGACY_BEST_KEY = "pharma_ninja_best";
const BEST_KEY = "michelle_apotheke_best";
const GRAVITY = 1320;
const ITEM_GRAVITY = 1060;
const LEGACY_BOSS_IMAGE_CANDIDATES = ["./boss-face.PNG", "./boss-face.png", "./boss.png", "./face-boss.png", "./bossfight.png"];
let BOSS_PEOPLE_ASSETS = ["./people/michelle1.webp"];
let BOSS_VOICE_ASSETS = ["./voices/michelle1.mp3", "./voices/michelle2.mp3"];
const INTRO_APOTHEKE_ASSET = "./assets/images/intro/apotheke.webp";
const INTRO_MICHELLE_HEAD_ASSET = "./assets/images/intro/michelle_head.webp";

const bossImageCache = new Map();
const INTRO_MIN_DURATION_SEC = 2.4;
const INTRO_TIMELINE_DURATION_SEC = 3.65;
const introLoadState = {
  active: false,
  done: false,
  progress: 0,
  visualProgress: 0,
  lastRenderAt: 0,
  text: "Initialisiere..."
};
const PERF_FLAG_KEY = "pharma_perf_hud";
const PERF_RING_SIZE = 300;
const PERF_STAGE_KEYS = [
  "spawnLoop",
  "cutCheck",
  "updateObjects",
  "updateFragments",
  "updateParticles",
  "updateEffects",
  "drawBackground",
  "drawObjects",
  "drawOverlays",
  "syncHud"
];

try {
  const legacyBest = localStorage.getItem(LEGACY_BEST_KEY);
  if (legacyBest !== null && localStorage.getItem(BEST_KEY) === null) {
    localStorage.setItem(BEST_KEY, legacyBest);
  }
} catch (_) {
  // Ignore storage migration issues.
}

function resolvePerfEnabled() {
  let queryEnabled = null;
  try {
    const params = new URLSearchParams(window.location.search);
    const perfParam = params.get("perf");
    if (perfParam === "1") queryEnabled = true;
    if (perfParam === "0") queryEnabled = false;
    if (perfParam === "1") localStorage.setItem(PERF_FLAG_KEY, "1");
    if (perfParam === "0") localStorage.removeItem(PERF_FLAG_KEY);
  } catch (_) {
    // Ignore URL/localStorage parsing issues.
  }
  if (queryEnabled !== null) return queryEnabled;
  try {
    return localStorage.getItem(PERF_FLAG_KEY) === "1";
  } catch (_) {
    return false;
  }
}

const perf = {
  enabled: resolvePerfEnabled(),
  ring: new Array(PERF_RING_SIZE),
  index: 0,
  filled: 0,
  worstMs: 0,
  worstAt: 0,
  frameStart: 0,
  current: null,
  hudEl: null,
  lastHudAt: 0
};

const canvasBounds = {
  left: 0,
  top: 0
};
const scoreAnchorCache = {
  x: 0,
  y: 0,
  dirty: true
};

const bgStaticLayer = {
  canvas: null,
  ctx: null,
  width: 0,
  height: 0,
  dirty: true
};

function setIntroLoadProgress(progress, text = "") {
  const next = clamp(Number(progress) || 0, 0, 1);
  introLoadState.progress = next;
  if (introLoadState.visualProgress <= 0 || next < introLoadState.visualProgress) {
    introLoadState.visualProgress = next;
  }
  if (text) introLoadState.text = String(text);
}

function ensurePerfHud() {
  if (!perf.enabled || perf.hudEl) return;
  const el = document.createElement("aside");
  el.className = "perf-hud";
  el.setAttribute("aria-hidden", "true");
  el.textContent = "Perf HUD aktiv...";
  app.append(el);
  perf.hudEl = el;
}

function perfFrameBegin(ts) {
  if (!perf.enabled) return;
  perf.frameStart = Number(ts) || performance.now();
  const sample = perf.current || {};
  for (const key of PERF_STAGE_KEYS) sample[key] = 0;
  sample.dtMs = 0;
  sample.topStage = "";
  sample.topMs = 0;
  perf.current = sample;
}

function perfStageStart() {
  return perf.enabled ? performance.now() : 0;
}

function perfStageEnd(stage, startedAt) {
  if (!perf.enabled || !perf.current) return;
  const elapsedMs = performance.now() - startedAt;
  perf.current[stage] += elapsedMs;
}

function percentile(values, q) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.floor((sorted.length - 1) * clamp(q, 0, 1));
  return sorted[idx];
}

function buildPerfHudText() {
  const len = perf.filled;
  if (!len) return "Perf: warte auf Frames...";
  const frames = [];
  const dtValues = [];
  for (let i = 0; i < len; i += 1) {
    const rec = perf.ring[i];
    if (!rec) continue;
    frames.push(rec);
    dtValues.push(rec.dtMs);
  }
  if (!frames.length) return "Perf: warte auf Frames...";
  const p50 = percentile(dtValues, 0.5);
  const p95 = percentile(dtValues, 0.95);
  const p99 = percentile(dtValues, 0.99);
  const worst = Math.max(...dtValues);
  const avgDt = dtValues.reduce((sum, v) => sum + v, 0) / dtValues.length;
  const fps = avgDt > 0.001 ? Math.min(999, 1000 / avgDt) : 999;

  const stageTotals = {};
  for (const key of PERF_STAGE_KEYS) stageTotals[key] = 0;
  for (const rec of frames) {
    for (const key of PERF_STAGE_KEYS) stageTotals[key] += rec[key] || 0;
  }
  const dominantStage = PERF_STAGE_KEYS.reduce((best, key) => (stageTotals[key] > stageTotals[best] ? key : best), PERF_STAGE_KEYS[0]);
  const dominantAvg = stageTotals[dominantStage] / frames.length;
  const worstFrame = frames.reduce((a, b) => (b.dtMs > a.dtMs ? b : a), frames[0]);
  const worstCause = worstFrame.topStage || dominantStage;
  const worstCauseMs = worstFrame.topMs || dominantAvg;

  return [
    `FPS ${fps.toFixed(1)} | dt p50 ${p50.toFixed(1)} / p95 ${p95.toFixed(1)} / p99 ${p99.toFixed(1)} ms`,
    `Worst ${worst.toFixed(1)} ms  Stage~ ${dominantStage} ${dominantAvg.toFixed(1)} ms`,
    `Top Jank Cause: ${worstCause} ${worstCauseMs.toFixed(1)} ms`
  ].join("\n");
}

function perfFrameEnd(ts) {
  if (!perf.enabled || !perf.current) return;
  const now = Number(ts) || performance.now();
  const dtMs = now - perf.frameStart;
  perf.current.dtMs = dtMs;
  let topStage = "";
  let topMs = 0;
  for (const key of PERF_STAGE_KEYS) {
    const ms = perf.current[key] || 0;
    if (ms > topMs) {
      topMs = ms;
      topStage = key;
    }
  }
  perf.current.topStage = topStage;
  perf.current.topMs = topMs;
  perf.ring[perf.index] = { ...perf.current };
  perf.index = (perf.index + 1) % PERF_RING_SIZE;
  perf.filled = Math.min(PERF_RING_SIZE, perf.filled + 1);
  perf.worstMs = Math.max(perf.worstMs, dtMs);
  perf.worstAt = now;

  if (perf.hudEl && (now - perf.lastHudAt > 220 || dtMs >= 30)) {
    perf.hudEl.textContent = buildPerfHudText();
    perf.lastHudAt = now;
  }
}

function fileNameWithoutExt(path) {
  const clean = String(path || "").split("?")[0];
  const file = clean.split("/").pop() || "";
  return file.replace(/\.[^.]+$/, "");
}

function bossNameKeyFromPath(path) {
  const stem = fileNameWithoutExt(path).toLowerCase().trim();
  if (!stem) return "";
  const normalized = stem
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_");
  const withoutTrailingNumber = normalized.replace(/(?:_)?\d+$/, "");
  const firstToken = withoutTrailingNumber.split("_")[0] || withoutTrailingNumber;
  return firstToken || normalized;
}

function ensureBossImageRecord(src) {
  if (!src) return null;
  const existing = bossImageCache.get(src);
  if (existing) return existing;
  const img = new Image();
  const rec = { img, ready: false, failed: false, src };
  img.onload = () => {
    rec.ready = true;
  };
  img.onerror = () => {
    rec.failed = true;
  };
  img.src = src;
  bossImageCache.set(src, rec);
  return rec;
}

function buildBossMediaRoster(peopleAssets = BOSS_PEOPLE_ASSETS, voiceAssets = BOSS_VOICE_ASSETS) {
  const voiceByName = new Map();
  for (const src of voiceAssets) {
    const key = bossNameKeyFromPath(src);
    if (!key) continue;
    if (!voiceByName.has(key)) voiceByName.set(key, []);
    voiceByName.get(key).push(src);
  }

  const byPerson = new Map();
  for (const src of peopleAssets) {
    const key = bossNameKeyFromPath(src);
    const personKey = key || "boss";
    if (!byPerson.has(personKey)) {
      byPerson.set(personKey, {
        key: personKey,
        images: [],
        voices: voiceByName.get(personKey) || []
      });
    }
    byPerson.get(personKey).images.push(src);
    ensureBossImageRecord(src);
  }
  const roster = [];
  for (const profile of byPerson.values()) {
    profile.images = uniqueList(profile.images);
    profile.voices = uniqueList(profile.voices);
    profile.imageSrc = profile.images[0] || "";
    roster.push(profile);
  }
  return roster;
}

let BOSS_MEDIA_ROSTER = buildBossMediaRoster();

function uniqueList(list) {
  const out = [];
  const seen = new Set();
  for (const item of list || []) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function normalizeDiscoveredPath(baseDir, href) {
  const h = String(href || "");
  if (!h || h.startsWith("javascript:") || h.startsWith("#")) return "";
  const trimmed = h.split("?")[0];
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("/")) return `.${trimmed}`;
  if (trimmed.startsWith("./")) return trimmed;
  return `${baseDir}${trimmed}`;
}

async function discoverFolderAssets(baseDir, extensionRegex) {
  try {
    const res = await fetch(baseDir, { cache: "no-store" });
    if (!res.ok) return [];
    const html = await res.text();
    const links = [...html.matchAll(/href=["']([^"']+)["']/gi)].map((m) => m[1]);
    return uniqueList(
      links
        .map((href) => normalizeDiscoveredPath(baseDir, href))
        .filter((p) => extensionRegex.test(p))
    );
  } catch (_) {
    return [];
  }
}

async function refreshBossMediaRoster() {
  const [peopleDiscovered, voicesDiscovered] = await Promise.all([
    discoverFolderAssets("./people/", /\.(png|jpg|jpeg|webp)$/i),
    discoverFolderAssets("./voices/", /\.(mp3|m4a|wav|ogg)$/i)
  ]);

  const people = uniqueList([...peopleDiscovered, ...BOSS_PEOPLE_ASSETS]);
  const voices = uniqueList([...voicesDiscovered, ...BOSS_VOICE_ASSETS]);
  const roster = buildBossMediaRoster(people, voices);
  if (roster.length) BOSS_MEDIA_ROSTER = roster;
  return BOSS_MEDIA_ROSTER;
}

let bossRosterRefreshTimer = 0;
let bossRosterRefreshInFlight = false;
const BOSS_ROSTER_REFRESH_INTERVAL_MS = 240000;
const ENABLE_BOSS_ROSTER_LIVE_REFRESH = false;
const BOSS_PERSON_COOLDOWN_LEN = 1;
const BOSS_VOICE_COOLDOWN_LEN = 3;
const bossRecentPersons = [];
const bossRecentVoices = [];

function pushRecent(list, value, maxLen) {
  const v = String(value || "").trim();
  if (!v || maxLen <= 0) return;
  const idx = list.indexOf(v);
  if (idx >= 0) list.splice(idx, 1);
  list.push(v);
  while (list.length > maxLen) list.shift();
}

function pickFromWithCooldown(candidates, recentList, maxRecent) {
  const list = (Array.isArray(candidates) ? candidates : []).filter(Boolean);
  if (!list.length) return "";
  const blocked = new Set(recentList.slice(Math.max(0, recentList.length - maxRecent)));
  const allowed = list.filter((v) => !blocked.has(String(v)));
  const pool = allowed.length ? allowed : list;
  return pool[Math.floor(Math.random() * pool.length)] || "";
}

function runBossRosterRefresh() {
  if (bossRosterRefreshInFlight) return;
  bossRosterRefreshInFlight = true;
  refreshBossMediaRoster()
    .then(() => preloadBossVoicesFromRoster({ limit: 2 }))
    .catch(() => {})
    .finally(() => {
      bossRosterRefreshInFlight = false;
      if (bossRosterRefreshTimer) clearTimeout(bossRosterRefreshTimer);
      bossRosterRefreshTimer = window.setTimeout(() => {
        scheduleBossRosterRefresh("timer");
      }, BOSS_ROSTER_REFRESH_INTERVAL_MS);
    });
}

function scheduleBossRosterRefresh(reason = "idle") {
  if (!ENABLE_BOSS_ROSTER_LIVE_REFRESH) return;
  if (reason === "idle" && typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(() => runBossRosterRefresh(), { timeout: 1800 });
    return;
  }
  const delay = reason === "timer" ? 120 : 480;
  window.setTimeout(() => runBossRosterRefresh(), delay);
}

function collectBossVoiceSources(roster = BOSS_MEDIA_ROSTER) {
  const sources = [];
  for (const profile of roster || []) {
    if (!profile || !Array.isArray(profile.voices)) continue;
    for (const src of profile.voices) {
      if (src) sources.push(src);
    }
  }
  return uniqueList(sources);
}

function pickBossMedia() {
  if (!BOSS_MEDIA_ROSTER.length) {
    return { key: "boss", imageSrc: LEGACY_BOSS_IMAGE_CANDIDATES[0], voiceSrc: "" };
  }
  const personKey = pickFromWithCooldown(
    BOSS_MEDIA_ROSTER.map((p) => p?.key || ""),
    bossRecentPersons,
    BOSS_PERSON_COOLDOWN_LEN
  );
  const profile =
    BOSS_MEDIA_ROSTER.find((p) => String(p?.key || "") === String(personKey || "")) ||
    BOSS_MEDIA_ROSTER[Math.floor(Math.random() * BOSS_MEDIA_ROSTER.length)];

  const imageSrc = pickFromWithCooldown(profile?.images || [profile?.imageSrc || ""], [], 0) || profile?.imageSrc || LEGACY_BOSS_IMAGE_CANDIDATES[0];
  let voiceSrc = pickFromWithCooldown(profile?.voices || [], bossRecentVoices, BOSS_VOICE_COOLDOWN_LEN);
  if (!voiceSrc) {
    const fallbackVoices = uniqueList([...collectBossVoiceSources(BOSS_MEDIA_ROSTER), ...BOSS_VOICE_ASSETS]);
    if (fallbackVoices.length) {
      voiceSrc = pickFromWithCooldown(fallbackVoices, bossRecentVoices, BOSS_VOICE_COOLDOWN_LEN);
    }
  }
  pushRecent(bossRecentPersons, profile?.key || "", BOSS_PERSON_COOLDOWN_LEN);
  pushRecent(bossRecentVoices, voiceSrc, BOSS_VOICE_COOLDOWN_LEN);
  return { key: profile.key, imageSrc, voiceSrc };
}

function getBossDisplayName(media) {
  const key = String(media?.key || "").trim();
  const fromImage = bossNameKeyFromPath(media?.imageSrc || "");
  const raw = (key && key !== "boss" ? key : fromImage || "boss").replace(/[_-]+/g, " ").trim();
  const withoutTrailingNumber = raw.replace(/[\s_-]*\d+\s*$/, "").trim();
  const cleaned = withoutTrailingNumber || raw;
  if (!cleaned) return "Boss";
  return cleaned
    .split(/\s+/)
    .map((part) => titleCaseToken(part))
    .join(" ");
}

function getBossNameForUi(o) {
  const direct = String(o?.bossName || "").trim();
  if (direct && direct.toLowerCase() !== "boss") return direct;

  const fromPortrait = bossNameKeyFromPath(o?.portraitSrc || "");
  const fromVoice = bossNameKeyFromPath(o?.voiceSrc || "");
  const raw = (fromPortrait || fromVoice || "").replace(/[_-]+/g, " ").trim();
  if (!raw) return "Boss";
  return raw
    .split(/\s+/)
    .map((part) => titleCaseToken(part))
    .join(" ");
}

const game = {
  width: 0,
  height: 0,
  dpr: 1,
  running: false,
  introRunning: false,
  introStart: 0,
  introRaf: 0,
  objects: [],
  fragments: [],
  particles: [],
  effects: [],
  trails: [],
  score: 0,
  combo: 1,
  maxLives: 3,
  lives: 3,
  flashTimer: 0,
  flashPower: 0,
  virusFlashTimer: 0,
  virusFlashPower: 0,
  paralysisTimer: 0,
  bossRewardTimer: 0,
  bossRewardPoints: 0,
  bossArrivalTimer: 0,
  bossArrivalText: "",
  bossRapidTimer: 0,
  bossRapidText: "",
  bossRapidMult: 1,
  specialRewardTimer: 0,
  specialRewardPoints: 0,
  specialRewardLabel: "",
  specialRewardGlow: "#ffe19c",
  bossHueBlend: 0,
  shakeTimer: 0,
  shakePower: 0,
  lastCutAt: 0,
  spawnTimer: 0,
  lullTimer: 0,
  lastTime: 0,
  elapsed: 0,
  pillsSliced: 0,
  nextBossTime: 28,
  bossBlockUntil: 0,
  nextSpecialAt: 10,
  specialBlockUntil: 0,
  specialCycleIndex: 0,
  specialPacksSinceBonus: 0,
  earlyHazardShown: false,
  firstBossHandled: false,
  frenzyActive: false,
  frenzyType: "",
  frenzyEndAt: 0,
  frenzySpawnTimer: 0,
  recutBlockedUntil: 0,
  difficulty: 1,
  loadScore: 0,
  lowDetailMode: false,
  pendingScorePopup: 0,
  lastScorePopupAt: 0,
  best: Number(localStorage.getItem(BEST_KEY) || localStorage.getItem(LEGACY_BEST_KEY) || 0)
};

const pointer = {
  active: false,
  pointerId: null,
  x: 0,
  y: 0,
  lastX: 0,
  lastY: 0,
  pendingX: 0,
  pendingY: 0,
  pendingAt: 0,
  hasPending: false,
  lastMoveAt: 0,
  moved: false,
  swipePillCuts: 0,
  swipeXSum: 0,
  swipeYSum: 0,
  swipeComboMilestone: 1
};

const gestureGuard = {
  active: false,
  startX: 0,
  startY: 0,
  edgeStart: false
};

const PILL_SPECS = [
  { type: "capsule", min: 24, max: 40, weight: 4 },
  { type: "capsuleSun", min: 24, max: 40, weight: 2 },
  { type: "capsuleBerry", min: 24, max: 40, weight: 2 },
  { type: "capsuleMint", min: 24, max: 40, weight: 2 },
  { type: "capsuleTilidin", min: 24, max: 40, weight: 1 },
  { type: "capsulePropofol", min: 24, max: 40, weight: 1 },
  { type: "tablet", min: 24, max: 40, weight: 4 },
  { type: "tabletAspirin", min: 24, max: 38, weight: 0 },
  { type: "tabletPink", min: 24, max: 40, weight: 2 },
  { type: "tabletLime", min: 24, max: 40, weight: 2 },
  { type: "tabletCetirizinMini", min: 18, max: 28, weight: 0 },
  { type: "tabletCetirizinGlobuli", min: 4, max: 6, weight: 0 },
  { type: "tabletVomex", min: 22, max: 34, weight: 1 },
  { type: "tabletBuscopan", min: 22, max: 34, weight: 1 },
  { type: "viagraBlue", min: 24, max: 36, weight: 1 },
  { type: "softgel", min: 22, max: 34, weight: 3 },
  { type: "softgelOmega", min: 22, max: 34, weight: 0 },
  { type: "softgelImupret", min: 22, max: 34, weight: 1 },
  { type: "insulinSyringe", min: 16, max: 24, weight: 0 },
  { type: "caplet", min: 24, max: 36, weight: 3 },
  { type: "capletIbuprofen", min: 24, max: 36, weight: 0 },
  { type: "blisterStrip", min: 30, max: 42, weight: 2 }
];

const PILL_SPEC_BY_TYPE = Object.fromEntries(PILL_SPECS.map((spec) => [spec.type, spec]));

const SPECIAL_PACK_SPECS = [
  { type: "packAspirin", min: 36, max: 50 },
  { type: "packIbuprofen", min: 36, max: 50 },
  { type: "packCetirizin", min: 36, max: 50 },
  { type: "packBlister", min: 54, max: 72, weight: 0.85 },
  { type: "packGlass", min: 48, max: 64, weight: 0.28 },
  { type: "packGlobuli", min: 38, max: 52, weight: 0.82 },
  { type: "packSuperPill", min: 40, max: 56, weight: 0.34 },
  { type: "packAntibiotika", min: 36, max: 50 },
  { type: "packInsulin", min: 36, max: 50 },
  { type: "packViagra", min: 36, max: 50 },
  { type: "packOmega3", min: 36, max: 50 },
  { type: "packTilidin", min: 36, max: 50 },
  { type: "packPropofol", min: 36, max: 50 },
  { type: "packVomex", min: 36, max: 50 },
  { type: "packBuscopan", min: 36, max: 50 },
  { type: "packImupret", min: 36, max: 50 }
];

const ACTIVE_SPECIAL_PACK_TYPES = new Set(["packAspirin", "packIbuprofen", "packCetirizin", "packViagra", "packBlister", "packGlass", "packGlobuli", "packSuperPill"]);
const SPECIAL_PACK_WEIGHT_FALLBACK = {
  packAspirin: 2.2,
  packIbuprofen: 2.2,
  packCetirizin: 2.2,
  packViagra: 0.45,
  packBlister: 1.6,
  packGlass: 1.34,
  packGlobuli: 1.46,
  packSuperPill: 0.56
};

const BONUS_SPECIAL_PACK_REWARDS = {
  packBlister: {
    points: 500,
    label: "BLISTER BONUS",
    tint: "#ffcd54",
    glow: "#ffe39c"
  },
  packGlass: {
    points: 800,
    label: "GLASS BONUS",
    tint: "#9fe4ff",
    glow: "#e4f8ff"
  }
};

const SPECIAL_PACK_INTERVAL_MIN = 26;
const SPECIAL_PACK_INTERVAL_MAX = 42;
const SPECIAL_PACK_START_MIN = 16;
const SPECIAL_PACK_START_MAX = 24;
const SPECIAL_PACK_SIZE_MULTIPLIER = 1.4;
const BONUS_PACK_PROGRESS_START_SEC = 18;
const BONUS_PACK_PROGRESS_FULL_SEC = 180;
const BLISTER_WEIGHT_EARLY_MULT = 2.05;
const BLISTER_WEIGHT_LATE_MULT = 3.4;
const GLASS_WEIGHT_EARLY_MULT = 1.05;
const GLASS_WEIGHT_LATE_MULT = 1.55;
const GLASS_BURST_MIN = 20;
const GLASS_BURST_MAX = 32;
const BONUS_PACK_EXTRA_CHANCE_MULT = 1.35;
const BONUS_PACK_PITY_THRESHOLD = 3;
const GLOBULI_UNLOCK_SCORE = 900;

const FRENZY_CONFIG = {
  packAspirin: {
    label: "ASPIRIN RUSH",
    tint: "#58ceff",
    glow: "#69deff",
    musicRoot: 392,
    spawnPool: [{ type: "tabletAspirin", weight: 14 }]
  },
  packIbuprofen: {
    label: "IBUPROFEN RUSH",
    tint: "#5df2ce",
    glow: "#63f5d5",
    musicRoot: 349,
    spawnPool: [{ type: "capletIbuprofen", weight: 14 }]
  },
  packCetirizin: {
    label: "CETIRIZIN RUSH",
    tint: "#c5a0ff",
    glow: "#d1b3ff",
    musicRoot: 440,
    spawnPool: [{ type: "tabletCetirizinMini", weight: 14 }]
  },
  packAntibiotika: {
    label: "ANTIBIOTIKA RUSH",
    tint: "#ffb86f",
    glow: "#ffc57d",
    musicRoot: 370,
    spawnPool: [
      { type: "capsuleSun", weight: 5 },
      { type: "capsuleBerry", weight: 5 },
      { type: "capsuleMint", weight: 5 }
    ]
  },
  packInsulin: {
    label: "INSULIN RUSH",
    tint: "#87d9ff",
    glow: "#9ee4ff",
    musicRoot: 415,
    spawnPool: [{ type: "insulinSyringe", weight: 16 }]
  },
  packViagra: {
    label: "VIAGRA RUSH",
    tint: "#7ab7ff",
    glow: "#85c1ff",
    musicRoot: 466,
    spawnPool: [
      { type: "viagraBlue", weight: 10 },
      { type: "tablet", weight: 1 }
    ]
  },
  packGlobuli: {
    label: "GLOBULI RUSH",
    tint: "#ff7fd4",
    glow: "#ffb0e9",
    musicRoot: 468,
    spawnRate: [0.03, 0.06],
    batch: [10, 18],
    duration: [8, 12],
    softCap: 64,
    spawnPool: [{ type: "globuliOrb", weight: 42 }]
  },
  packSuperPill: {
    label: "SUPER RUSH",
    tint: "#ffd36f",
    glow: "#ffe8a0",
    musicRoot: 500,
    spawnRate: [0.045, 0.085],
    batch: [5, 9],
    duration: [8, 12],
    softCap: 28,
    spawnPool: [
      { type: "capsuleSun", weight: 3 },
      { type: "capsuleBerry", weight: 3 },
      { type: "capsuleMint", weight: 3 },
      { type: "tabletAspirin", weight: 3 },
      { type: "capletIbuprofen", weight: 3 },
      { type: "tabletCetirizinMini", weight: 3 },
      { type: "viagraBlue", weight: 2 },
      { type: "softgelOmega", weight: 2 },
      { type: "softgelImupret", weight: 2 },
      { type: "capsuleTilidin", weight: 2 },
      { type: "capsulePropofol", weight: 2 },
      { type: "tabletVomex", weight: 2 },
      { type: "tabletBuscopan", weight: 2 }
    ]
  },
  packOmega3: {
    label: "OMEGA-3 RUSH",
    tint: "#d29a5f",
    glow: "#e0a768",
    musicRoot: 330,
    spawnPool: [{ type: "softgelOmega", weight: 14 }]
  },
  packTilidin: {
    label: "TILIDIN RUSH",
    tint: "#ffb98e",
    glow: "#ffcda9",
    musicRoot: 348,
    spawnPool: [{ type: "capsuleTilidin", weight: 14 }]
  },
  packPropofol: {
    label: "PROPOFOL RUSH",
    tint: "#9fd4df",
    glow: "#bde8f2",
    musicRoot: 332,
    spawnPool: [{ type: "capsulePropofol", weight: 14 }]
  },
  packVomex: {
    label: "VOMEX RUSH",
    tint: "#f0a6cf",
    glow: "#ffc3e2",
    musicRoot: 428,
    spawnPool: [{ type: "tabletVomex", weight: 14 }]
  },
  packBuscopan: {
    label: "BUSCOPAN RUSH",
    tint: "#95db97",
    glow: "#b6efb8",
    musicRoot: 392,
    spawnPool: [{ type: "tabletBuscopan", weight: 14 }]
  },
  packImupret: {
    label: "IMUPRET RUSH",
    tint: "#d9ab6f",
    glow: "#efc891",
    musicRoot: 318,
    spawnPool: [{ type: "softgelImupret", weight: 14 }]
  }
};

const SLICE_CONFIG = {
  capsule: { split: 0.46, driftMin: 180, driftMax: 300, lifeMin: 1.2, lifeMax: 1.75, rotMin: 2.8, rotMax: 4.6, shards: 3, gravityScale: 1.02 },
  capsuleSun: { split: 0.46, driftMin: 180, driftMax: 300, lifeMin: 1.2, lifeMax: 1.75, rotMin: 2.8, rotMax: 4.6, shards: 3, gravityScale: 1.02 },
  capsuleBerry: { split: 0.46, driftMin: 180, driftMax: 300, lifeMin: 1.2, lifeMax: 1.75, rotMin: 2.8, rotMax: 4.6, shards: 3, gravityScale: 1.02 },
  capsuleMint: { split: 0.46, driftMin: 180, driftMax: 300, lifeMin: 1.2, lifeMax: 1.75, rotMin: 2.8, rotMax: 4.6, shards: 3, gravityScale: 1.02 },
  capsuleTilidin: { split: 0.46, driftMin: 180, driftMax: 300, lifeMin: 1.2, lifeMax: 1.75, rotMin: 2.8, rotMax: 4.6, shards: 3, gravityScale: 1.02 },
  capsulePropofol: { split: 0.46, driftMin: 180, driftMax: 300, lifeMin: 1.2, lifeMax: 1.75, rotMin: 2.8, rotMax: 4.6, shards: 3, gravityScale: 1.02 },
  tablet: { split: 0.34, driftMin: 125, driftMax: 220, lifeMin: 1.0, lifeMax: 1.45, rotMin: 2.2, rotMax: 3.6, shards: 7, gravityScale: 1.18 },
  tabletAspirin: { split: 0.34, driftMin: 125, driftMax: 220, lifeMin: 1.0, lifeMax: 1.45, rotMin: 2.2, rotMax: 3.6, shards: 7, gravityScale: 1.18 },
  tabletPink: { split: 0.34, driftMin: 125, driftMax: 220, lifeMin: 1.0, lifeMax: 1.45, rotMin: 2.2, rotMax: 3.6, shards: 7, gravityScale: 1.18 },
  tabletLime: { split: 0.34, driftMin: 125, driftMax: 220, lifeMin: 1.0, lifeMax: 1.45, rotMin: 2.2, rotMax: 3.6, shards: 7, gravityScale: 1.18 },
  tabletCetirizinMini: { split: 0.34, driftMin: 125, driftMax: 220, lifeMin: 1.0, lifeMax: 1.45, rotMin: 2.2, rotMax: 3.6, shards: 7, gravityScale: 1.18 },
  tabletCetirizinGlobuli: { split: 0.34, driftMin: 125, driftMax: 220, lifeMin: 0.95, lifeMax: 1.35, rotMin: 2.2, rotMax: 3.6, shards: 6, gravityScale: 1.2 },
  tabletVomex: { split: 0.34, driftMin: 125, driftMax: 220, lifeMin: 1.0, lifeMax: 1.45, rotMin: 2.2, rotMax: 3.6, shards: 7, gravityScale: 1.18 },
  tabletBuscopan: { split: 0.34, driftMin: 125, driftMax: 220, lifeMin: 1.0, lifeMax: 1.45, rotMin: 2.2, rotMax: 3.6, shards: 7, gravityScale: 1.18 },
  viagraBlue: { split: 0.38, driftMin: 150, driftMax: 250, lifeMin: 1.1, lifeMax: 1.55, rotMin: 2.4, rotMax: 3.9, shards: 6, gravityScale: 1.12 },
  softgel: { split: 0.5, driftMin: 200, driftMax: 320, lifeMin: 1.25, lifeMax: 1.75, rotMin: 3.2, rotMax: 5.1, shards: 4, gravityScale: 0.95 },
  softgelOmega: { split: 0.5, driftMin: 200, driftMax: 320, lifeMin: 1.25, lifeMax: 1.75, rotMin: 3.2, rotMax: 5.1, shards: 4, gravityScale: 0.95 },
  softgelImupret: { split: 0.5, driftMin: 200, driftMax: 320, lifeMin: 1.25, lifeMax: 1.75, rotMin: 3.2, rotMax: 5.1, shards: 4, gravityScale: 0.95 },
  insulinSyringe: { split: 0.45, driftMin: 150, driftMax: 260, lifeMin: 1.05, lifeMax: 1.5, rotMin: 2.8, rotMax: 4.6, shards: 5, gravityScale: 1.1 },
  caplet: { split: 0.38, driftMin: 160, driftMax: 270, lifeMin: 1.15, lifeMax: 1.55, rotMin: 2.6, rotMax: 4.1, shards: 5, gravityScale: 1.06 },
  capletIbuprofen: { split: 0.38, driftMin: 160, driftMax: 270, lifeMin: 1.15, lifeMax: 1.55, rotMin: 2.6, rotMax: 4.1, shards: 5, gravityScale: 1.06 },
  blisterStrip: { split: 0.44, driftMin: 170, driftMax: 260, lifeMin: 1.2, lifeMax: 1.7, rotMin: 2.2, rotMax: 3.6, shards: 6, gravityScale: 1.12 },
  packAspirin: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packIbuprofen: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packCetirizin: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packAntibiotika: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packInsulin: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packViagra: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packBlister: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packGlass: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packGlobuli: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packOmega3: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packTilidin: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packPropofol: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packVomex: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packBuscopan: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  packImupret: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 }
};

const BOSS_ACTIVE_DURATION = 8.4;
const FRENZY_SPAWN_DELAY_MIN = 0.12;
const FRENZY_SPAWN_DELAY_MAX = 0.22;
const FRENZY_BATCH_MIN = 1;
const FRENZY_BATCH_MAX = 3;
const FRENZY_ACTIVE_PILL_SOFT_CAP = 15;
const MAX_FRAGMENT_RECUT_LEVEL = 2;
const MAX_RECUTS_PER_SLASH = 2;
const MAX_FRAGMENTS = 180;
const MAX_PARTICLES = 420;
const ENABLE_FRAGMENT_RECUT = true;
const ENABLE_FRAGMENT_SHARDS = false;
const RECUT_DISABLE_OBJECTS_THRESHOLD = 32;
const RECUT_DISABLE_ACTIVE_PILLS_THRESHOLD = 13;
const RECUT_DISABLE_FRAGMENTS_THRESHOLD = 124;
const RECUT_NEW_FRAGMENT_LOCK_MS = 52;
const RECUT_POST_FRENZY_LOCK_SEC = 0.9;
const PILL_HIT_FEEDBACK_DURATION = 0.14;
const PILL_HIT_FEEDBACK_MAX_ACTIVE = 120;
const PILL_HIT_SHAKE_TIME = 0.065;
const PILL_HIT_SHAKE_POWER = 1.6;
const SCORE_POPUP_BATCH_INTERVAL_MS = 70;
const LOW_DETAIL_LOAD_THRESHOLD = 250;
const FRAGMENT_FAST_RENDER_THRESHOLD = 130;
const PARTICLE_FAST_RENDER_THRESHOLD = 280;
const MAX_TRAIL_POINTS = 14;
const PARTICLE_POOL_MAX = MAX_PARTICLES * 2;
const EFFECT_POOL_MAX = 260;
const BOSS_POST_COOLDOWN_MIN = 9;
const BOSS_POST_COOLDOWN_MAX = 14;
const BOSS_BASE_HP = 13;
const BOSS_HP_DIFFICULTY_SCALE = 0.55;
const BOSS_VOICE_HP_PER_SEC = 0.9;
const BOSS_VOICE_HP_PROTECT_RATIO = 0.26;
const BOSS_DAMAGE_DURING_VOICE = 0.55;
const BOSS_DAMAGE_AFTER_VOICE = 2.6;
const BOSS_HIT_BASE_POINTS = 12;
const BG_MED_LABELS = ["ASPIRIN", "IBUPROFEN", "CETIRIZIN", "VIAGRA", "HUSTEN", "ALLERGIE", "SALBE", "NASE"];

const audio = new AudioEngine();
const assetSystem = new AssetSystem();

function preloadBossVoicesFromRoster(options = {}) {
  const {
    limit = 2,
    preferKey = "",
    include = []
  } = options;

  const max = Math.max(0, Math.floor(Number(limit) || 0));
  if (max <= 0) return;

  const preloadSet = new Set(
    (Array.isArray(include) ? include : [])
      .map((v) => String(v || "").trim())
      .filter(Boolean)
  );

  const pickVoice = (profile) => {
    if (!profile || !Array.isArray(profile.voices) || !profile.voices.length) return "";
    return profile.voices[Math.floor(Math.random() * profile.voices.length)] || "";
  };

  const preferred = BOSS_MEDIA_ROSTER.find((p) => String(p?.key || "") === String(preferKey || ""));
  const preferredVoice = pickVoice(preferred);
  if (preferredVoice) preloadSet.add(preferredVoice);

  const shuffled = BOSS_MEDIA_ROSTER.slice();
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  for (const profile of shuffled) {
    if (preloadSet.size >= max) break;
    const voice = pickVoice(profile);
    if (!voice) continue;
    preloadSet.add(voice);
  }

  const voices = [...preloadSet].slice(0, max);
  if (!voices.length) return;
  audio.preloadBossVoices(voices).catch(() => {});
}

let PILL_SPECS_RUNTIME = PILL_SPECS;
let PILL_SPEC_BY_TYPE_RUNTIME = PILL_SPEC_BY_TYPE;
let SPECIAL_PACK_SPECS_RUNTIME = SPECIAL_PACK_SPECS;
let FRENZY_CONFIG_RUNTIME = FRENZY_CONFIG;
let SLICE_CONFIG_RUNTIME = SLICE_CONFIG;
let SPECIAL_PACK_INTERVAL_MIN_RUNTIME = SPECIAL_PACK_INTERVAL_MIN;
let SPECIAL_PACK_INTERVAL_MAX_RUNTIME = SPECIAL_PACK_INTERVAL_MAX;
let SPECIAL_PACK_START_MIN_RUNTIME = SPECIAL_PACK_START_MIN;
let SPECIAL_PACK_START_MAX_RUNTIME = SPECIAL_PACK_START_MAX;
let FRENZY_ACTIVE_PILL_SOFT_CAP_RUNTIME = FRENZY_ACTIVE_PILL_SOFT_CAP;

const hudCache = {
  score: null,
  combo: null,
  best: null,
  lives: null
};
const particlePool = [];
const effectPool = [];

function acquireParticle() {
  return particlePool.pop() || {};
}

function releaseParticle(p) {
  if (!p || particlePool.length >= PARTICLE_POOL_MAX) return;
  particlePool.push(p);
}

function acquireEffect() {
  return effectPool.pop() || {};
}

function releaseEffect(fx) {
  if (!fx || effectPool.length >= EFFECT_POOL_MAX) return;
  effectPool.push(fx);
}

function markStaticBackgroundDirty() {
  bgStaticLayer.dirty = true;
}

function ensureLifeIcons() {
  if (lifeHeartNodes.length === game.maxLives) return;
  livesEl.textContent = "";
  lifeHeartNodes.length = 0;
  for (let i = 0; i < game.maxLives; i += 1) {
    const lifeIcon = document.createElement("span");
    lifeIcon.className = "life-heart";
    livesEl.append(lifeIcon);
    lifeHeartNodes.push(lifeIcon);
  }
}

function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const vv = window.visualViewport;
  const layoutW = Math.round(window.innerWidth || 0);
  const layoutH = Math.round(window.innerHeight || 0);
  const clientW = Math.round(document.documentElement.clientWidth || 0);
  const clientH = Math.round(document.documentElement.clientHeight || 0);
  // Safari visualViewport can temporarily jitter while browser UI animates.
  // Prefer the stable layout viewport to avoid over-scaling/clipping at the top.
  const visualW = vv ? Math.round(vv.width || 0) : 0;
  const visualH = vv ? Math.round(vv.height || 0) : 0;
  const vw = Math.max(layoutW, clientW, visualW);
  const vh = Math.max(layoutH, clientH, visualH);
  document.documentElement.style.setProperty("--app-height", `${vh}px`);
  game.dpr = dpr;
  game.width = vw;
  game.height = vh;
  canvas.width = Math.floor(game.width * dpr);
  canvas.height = Math.floor(game.height * dpr);
  canvas.style.width = `${game.width}px`;
  canvas.style.height = `${game.height}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const rect = canvas.getBoundingClientRect();
  canvasBounds.left = rect.left;
  canvasBounds.top = rect.top;
  scoreAnchorCache.dirty = true;
  markStaticBackgroundDirty();
}

async function tryEnterFullscreen() {
  if (!document.fullscreenEnabled) return;
  if (document.fullscreenElement) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: "hide" });
  } catch (_) {
    // Ignore when browser blocks fullscreen in this context.
  }
}

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function pickWeighted(list) {
  let total = 0;
  for (const item of list) total += item.weight;
  let roll = rand(0, total);
  for (const item of list) {
    roll -= item.weight;
    if (roll <= 0) return item;
  }
  return list[list.length - 1];
}

function randInt(min, max) {
  return Math.floor(rand(min, max + 1));
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function easeInOut(v) {
  const t = clamp(v, 0, 1);
  return t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2;
}

function hasActiveBoss() {
  return game.objects.some((o) => o.kind === "boss" && !o.sliced);
}

function getActiveBoss() {
  return game.objects.find((o) => o.kind === "boss" && !o.sliced) || null;
}

function hasActiveSpecialPack() {
  return game.objects.some((o) => o.kind === "specialPack" && !o.sliced);
}

function getFrenzyProfile(type = game.frenzyType) {
  return FRENZY_CONFIG_RUNTIME[type] || FRENZY_CONFIG_RUNTIME.packAspirin || FRENZY_CONFIG.packAspirin;
}

function getBonusSpecialPackReward(type) {
  return BONUS_SPECIAL_PACK_REWARDS[type] || null;
}

function isSuperSpecialPackType(type = "") {
  return /super/i.test(String(type || ""));
}

function applyRuntimeContentConfig(config) {
  if (!config || typeof config !== "object") return;

  if (Array.isArray(config.pillSpecs) && config.pillSpecs.length) {
    PILL_SPECS_RUNTIME = config.pillSpecs;
    PILL_SPEC_BY_TYPE_RUNTIME = Object.fromEntries(PILL_SPECS_RUNTIME.map((spec) => [spec.type, spec]));
  }

  if (Array.isArray(config.specialPackSpecs) && config.specialPackSpecs.length) {
    SPECIAL_PACK_SPECS_RUNTIME = config.specialPackSpecs;
  }

  if (config.frenzyConfig && typeof config.frenzyConfig === "object" && Object.keys(config.frenzyConfig).length) {
    FRENZY_CONFIG_RUNTIME = config.frenzyConfig;
  }

  if (config.sliceConfig && typeof config.sliceConfig === "object" && Object.keys(config.sliceConfig).length) {
    SLICE_CONFIG_RUNTIME = config.sliceConfig;
  }

  const spawnDefaults = config.spawnDefaults;
  if (!spawnDefaults || typeof spawnDefaults !== "object") return;
  if (Array.isArray(spawnDefaults.specialInterval) && spawnDefaults.specialInterval.length >= 2) {
    SPECIAL_PACK_INTERVAL_MIN_RUNTIME = spawnDefaults.specialInterval[0];
    SPECIAL_PACK_INTERVAL_MAX_RUNTIME = spawnDefaults.specialInterval[1];
  }
  if (Array.isArray(spawnDefaults.specialStart) && spawnDefaults.specialStart.length >= 2) {
    SPECIAL_PACK_START_MIN_RUNTIME = spawnDefaults.specialStart[0];
    SPECIAL_PACK_START_MAX_RUNTIME = spawnDefaults.specialStart[1];
  }
  if (Number.isFinite(spawnDefaults.frenzySoftCap)) {
    FRENZY_ACTIVE_PILL_SOFT_CAP_RUNTIME = Math.max(6, Math.floor(spawnDefaults.frenzySoftCap));
  }
}

function countActivePills() {
  let count = 0;
  for (const o of game.objects) {
    if (o.sliced) continue;
    if (o.kind === "pill" || o.kind === "specialPack") count += 1;
  }
  return count;
}

function getRenderablePillSpecs(list = PILL_SPECS_RUNTIME) {
  const out = [];
  for (const spec of list || []) {
    const type = String(spec?.type || "");
    if (!type) continue;
    if (!assetSystem.getImageRecordByType(type)?.ready) continue;
    out.push(spec);
  }
  return out;
}

function canRecutNow() {
  if (!ENABLE_FRAGMENT_RECUT) return false;
  if (game.frenzyActive) return false;
  if (game.elapsed < game.recutBlockedUntil) return false;
  if (game.lowDetailMode) return false;
  if (game.objects.length >= RECUT_DISABLE_OBJECTS_THRESHOLD) return false;
  if (game.fragments.length >= RECUT_DISABLE_FRAGMENTS_THRESHOLD) return false;
  if (countActivePills() >= RECUT_DISABLE_ACTIVE_PILLS_THRESHOLD) return false;
  return true;
}

function getBossRenderSize(o) {
  const base = o.size * 3.05;
  const src = o?.portraitSrc || LEGACY_BOSS_IMAGE_CANDIDATES[0];
  const rec = ensureBossImageRecord(src);
  const img = rec?.ready ? rec.img : null;
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    const ar = img.naturalWidth / img.naturalHeight;
    if (ar >= 1) {
      return { w: base, h: base / ar };
    }
    return { w: base * ar, h: base };
  }
  return { w: base * 0.84, h: base * 0.84 };
}

function spawnBoss() {
  if (hasActiveBoss()) return;
  const media = pickBossMedia();
  if (!audio.getBossVoiceDuration(media.voiceSrc)) {
    preloadBossVoicesFromRoster({ limit: 1, preferKey: media.key, include: [media.voiceSrc] });
  }
  const bossName = getBossDisplayName(media);
  const size = Math.max(102, Math.min(170, game.width * 0.24));
  const x = game.width * 0.5 + rand(-Math.min(44, game.width * 0.06), Math.min(44, game.width * 0.06));
  const y = game.height * 0.39 + rand(-Math.min(16, game.height * 0.02), Math.min(16, game.height * 0.02));
  const voiceDuration = audio.getBossVoiceDuration(media.voiceSrc);
  const safeVoiceDuration = Number.isFinite(voiceDuration) && voiceDuration > 0.35 ? voiceDuration : BOSS_ACTIVE_DURATION;
  const hpFromVoice = Math.ceil(safeVoiceDuration * BOSS_VOICE_HP_PER_SEC);
  const hp = BOSS_BASE_HP + Math.floor(game.difficulty * BOSS_HP_DIFFICULTY_SCALE) + hpFromVoice;
  const bossVoiceEndAt = game.elapsed + safeVoiceDuration;

  game.objects.push({
    id: Math.random().toString(36).slice(2),
    kind: "boss",
    type: "boss",
    x,
    y,
    vx: rand(-10, 10),
    vy: rand(-8, 8),
    rot: 0,
    angle: 0,
    size,
    sliced: false,
    hitCooldown: 0,
    enteredArena: false,
    bossHp: hp,
    bossMaxHp: hp,
    bossPhase: "duel",
    bossSpawnAt: game.elapsed,
    bossExpireAt: null,
    bossLifetime: Infinity,
    duelStart: -1,
    duelMinDuration: 6,
    portraitSrc: media.imageSrc,
    voiceSrc: media.voiceSrc,
    bossVoiceEndAt,
    bossVoiceFinished: false,
    bossFinisherApplied: false,
    bossLastHitAt: -999,
    bossRapidStreak: 0,
    bossName,
    bossMoveSeed: rand(0, Math.PI * 2),
    bossShakeTime: 0,
    bossShakeAmp: 0
  });

  showBossArrivalPopup(bossName);
  audio.setHighlightMusic(true);
  audio.playBossVoice(media.voiceSrc);
}

function spawnObject(options = {}) {
  const { forceKind = null, forceType = null, frenzy = false } = options;
  let kind = forceKind;
  let type = forceType;
  let size;
  let packGlowTint = "";
  let packGlowColor = "";
  let packGlowStrength = 1;
  const frenzyProfile = game.frenzyActive ? getFrenzyProfile() : null;
  const hazardsDisabled = Boolean(game.frenzyActive && frenzyProfile?.hazardsDisabled !== false);

  if (!kind) {
    const hazardChance = hazardsDisabled ? 0 : game.elapsed < 8 ? 0 : game.elapsed < 16 ? 0.1 : 0.2;
    const roll = Math.random();
    if (roll < hazardChance) {
      kind = Math.random() < 0.66 ? "virus" : "syringe";
    } else {
      kind = "pill";
    }
  }

  if ((kind === "virus" || kind === "syringe") && hazardsDisabled) {
    kind = "pill";
  }

  if (kind === "specialPack") {
    const special = SPECIAL_PACK_SPECS_RUNTIME.find((spec) => spec.type === type) || SPECIAL_PACK_SPECS_RUNTIME[0] || SPECIAL_PACK_SPECS[0];
    type = special.type;
    const min = Number.isFinite(special.min) ? special.min : 36;
    const max = Number.isFinite(special.max) ? special.max : min;
    size = (min + max) * 0.5 * SPECIAL_PACK_SIZE_MULTIPLIER;
    const bonus = getBonusSpecialPackReward(type);
    const rush = getFrenzyProfile(type);
    const profile = bonus || rush;
    packGlowTint = String(profile?.tint || "#7ab7ff");
    packGlowColor = String(profile?.glow || packGlowTint);
    packGlowStrength = bonus ? 1.7 : 1.35;
  } else if (kind === "pill") {
    if (type === "globuliOrb") {
      size = 11;
    } else {
    const renderablePool = getRenderablePillSpecs(PILL_SPECS_RUNTIME);
    if (!renderablePool.length) return;
    const spec = type ? renderablePool.find((entry) => entry.type === type) : pickWeighted(renderablePool);
    const chosen = spec || pickWeighted(renderablePool) || renderablePool[0];
    type = chosen.type;
    const min = Number.isFinite(chosen.min) ? chosen.min : 24;
    const max = Number.isFinite(chosen.max) ? chosen.max : min;
    size = (min + max) * 0.5;
    }
  } else if (kind === "syringe") {
    type = "syringe";
    size = 59;
  } else {
    type = "virus";
    size = 31;
  }

  const x = rand(size, game.width - size);
  const y = game.height + size + rand(20, 90);
  const apexMin = frenzy ? 0.17 : kind === "specialPack" ? 0.22 : 0.2;
  const apexMax = frenzy ? 0.34 : kind === "specialPack" ? 0.4 : 0.44;
  const targetApexY = rand(game.height * apexMin, game.height * apexMax);
  const deltaY = Math.max(120, y - targetApexY);
  const neededVy = Math.sqrt(2 * ITEM_GRAVITY * deltaY);
  const baseBoost = frenzy ? rand(4, 12) : kind === "specialPack" ? rand(6, 14) : rand(8, 18);
  const diffBoost = game.difficulty * (frenzy ? 1.2 : 1.8);
  let baseVy = -(neededVy + baseBoost + diffBoost);
  // Hard cap so items never overshoot too far above the visible area.
  const maxRiseDelta = Math.max(120, y - game.height * 0.08);
  const maxVyMag = Math.sqrt(2 * ITEM_GRAVITY * maxRiseDelta);
  baseVy = Math.max(baseVy, -maxVyMag);
  const horizontalRange = frenzy ? 46 : kind === "specialPack" ? 30 : 84;
  const vx = rand(-horizontalRange, horizontalRange);

  game.objects.push({
    id: Math.random().toString(36).slice(2),
    kind,
    type,
    x,
    y,
    vx,
    vy: baseVy,
    rot: rand(-0.7, 0.7),
    angle: rand(0, Math.PI * 2),
    size,
    sliced: false,
    hitCooldown: 0,
    enteredArena: false,
    glowSeed: rand(0, Math.PI * 2),
    packGlowTint,
    packGlowColor,
    packGlowStrength
  });
}

function spawnSpecialPack() {
  const packs = (SPECIAL_PACK_SPECS_RUNTIME.length ? SPECIAL_PACK_SPECS_RUNTIME : SPECIAL_PACK_SPECS).filter((pack) =>
    ACTIVE_SPECIAL_PACK_TYPES.has(pack.type) &&
    (pack.type !== "packGlobuli" || game.score >= GLOBULI_UNLOCK_SCORE)
  );
  if (!packs.length) return;
  const bonusTypes = new Set(["packBlister", "packGlass"]);
  const forceBonus = game.specialPacksSinceBonus >= BONUS_PACK_PITY_THRESHOLD;
  const progress = clamp((game.elapsed - BONUS_PACK_PROGRESS_START_SEC) / (BONUS_PACK_PROGRESS_FULL_SEC - BONUS_PACK_PROGRESS_START_SEC), 0, 1);
  const scoreProgress = clamp((game.score - 1000) / 9000, 0, 1);
  const blisterMult = BLISTER_WEIGHT_EARLY_MULT + (BLISTER_WEIGHT_LATE_MULT - BLISTER_WEIGHT_EARLY_MULT) * progress;
  const glassMult = GLASS_WEIGHT_EARLY_MULT + (GLASS_WEIGHT_LATE_MULT - GLASS_WEIGHT_EARLY_MULT) * progress;
  const weightedPacks = packs.map((pack) => ({
    ...pack,
    weight: (() => {
      const baseWeight =
        (Number.isFinite(pack.weight) ? Number(pack.weight) : SPECIAL_PACK_WEIGHT_FALLBACK[pack.type] || 1) *
        (pack.type === "packBlister" ? blisterMult : pack.type === "packGlass" ? glassMult : 1) *
        (bonusTypes.has(pack.type) ? BONUS_PACK_EXTRA_CHANCE_MULT : 1);
      if (pack.type === "packGlass") return baseWeight * (1.35 + scoreProgress * 2.8);
      if (pack.type === "packGlobuli") return baseWeight * (1.25 + scoreProgress * 2.2);
      if (isSuperSpecialPackType(pack.type)) return baseWeight * (1.15 + scoreProgress * 3.1);
      return baseWeight;
    })()
  }));
  const pool = forceBonus ? weightedPacks.filter((pack) => bonusTypes.has(pack.type)) : weightedPacks;
  const spec = pickWeighted(pool.length ? pool : weightedPacks);
  spawnObject({ forceKind: "specialPack", forceType: spec.type });
  if (bonusTypes.has(spec.type)) {
    game.specialPacksSinceBonus = 0;
  } else {
    game.specialPacksSinceBonus += 1;
  }
}

function scheduleNextBossTime(fromElapsed = game.elapsed) {
  const earliest = 22;
  const latest = 36;
  const accel = Math.min(7, Math.floor(game.elapsed / 65));
  const minDelay = Math.max(14, earliest - accel);
  const maxDelay = Math.max(22, latest - accel * 1.1);
  game.nextBossTime = fromElapsed + rand(minDelay, maxDelay);
}

function applyPostBossCooldown(fromElapsed = game.elapsed) {
  const cooldownUntil = fromElapsed + rand(BOSS_POST_COOLDOWN_MIN, BOSS_POST_COOLDOWN_MAX);
  game.bossBlockUntil = Math.max(game.bossBlockUntil, cooldownUntil);
  // If the planned next boss time is already in the past, push it a bit beyond the cooldown.
  if (game.nextBossTime <= cooldownUntil) {
    game.nextBossTime = cooldownUntil + rand(2, 6);
  }
}

function activateFrenzy(packType) {
  const profile = getFrenzyProfile(packType);
  const durationRange = Array.isArray(profile.duration) ? profile.duration : [7, 12];
  const duration = rand(durationRange[0], durationRange[1]);
  audio.playSpecialPack();
  game.frenzyActive = true;
  game.frenzyType = packType;
  game.frenzyEndAt = game.elapsed + duration;
  game.recutBlockedUntil = Math.max(game.recutBlockedUntil, game.frenzyEndAt + RECUT_POST_FRENZY_LOCK_SEC);
  game.bossBlockUntil = Math.max(game.bossBlockUntil, game.frenzyEndAt + rand(8, 12));
  game.specialBlockUntil = Math.max(game.specialBlockUntil, game.frenzyEndAt + rand(16, 24));
  game.nextSpecialAt = Math.max(game.nextSpecialAt, game.pillsSliced + randInt(14, 22));
  game.frenzySpawnTimer = 0;
  game.spawnTimer = 0;
  game.lullTimer = 0;
  audio.startFrenzyMusic(profile.musicRoot, profile.musicMode || "intense");
}

function endFrenzy() {
  game.frenzyActive = false;
  game.frenzyType = "";
  game.frenzyEndAt = 0;
  game.frenzySpawnTimer = 0;
  audio.stopFrenzyMusic();
  if (hasActiveBoss()) audio.setHighlightMusic(true);
}

function spawnFrenzyPill() {
  const profile = getFrenzyProfile();
  const pool = Array.isArray(profile.spawnPool) && profile.spawnPool.length ? profile.spawnPool : PILL_SPECS_RUNTIME;
  const pick = pickWeighted(pool);
  spawnObject({ forceKind: "pill", forceType: pick.type, frenzy: true });
}

function spawnGlassBurstPills(originX, originY, amount = randInt(GLASS_BURST_MIN, GLASS_BURST_MAX)) {
  const renderablePool = getRenderablePillSpecs(PILL_SPECS_RUNTIME);
  if (!renderablePool.length) return 0;
  const count = clamp(Math.floor(Number(amount) || 0), 1, 24);
  let spawned = 0;
  for (let i = 0; i < count; i += 1) {
    const pick = pickWeighted(renderablePool);
    if (!pick?.type) continue;
    spawnObject({ forceKind: "pill", forceType: pick.type, frenzy: false });
    const pill = game.objects[game.objects.length - 1];
    if (!pill || pill.kind !== "pill") continue;
    const burstAngle = rand(-Math.PI * 0.92, -Math.PI * 0.08);
    const burstSpeed = rand(280, 460);
    pill.x = clamp(originX + rand(-20, 20), pill.size, game.width - pill.size);
    pill.y = clamp(originY + rand(-16, 16), pill.size, game.height - pill.size);
    pill.vx = Math.cos(burstAngle) * burstSpeed + rand(-24, 24);
    pill.vy = Math.sin(burstAngle) * burstSpeed - rand(80, 140);
    pill.enteredArena = true;
    spawned += 1;
  }
  return spawned;
}

function setHudVisible(visible) {
  hudEl.classList.toggle("hidden", !visible);
}

function setLoadingVisible(visible, text = "") {
  if (!loadingScreen) return;
  loadingScreen.classList.toggle("visible", visible);
  if (loadingStatus && text) loadingStatus.textContent = text;
}

const MEDICATION_NAME_BY_TYPE = {
  capsule: "Kapsel",
  capsuleSun: "Vitamin",
  capsuleBerry: "Vitamin",
  capsuleMint: "Vitamin",
  capsuleTilidin: "Tilidin",
  capsulePropofol: "Propofol",
  capsuleAmoxicillin: "Amoxicillin",
  capsuleCephalexin: "Cephalexin",
  tablet: "Tablette",
  tabletAspirin: "Aspirin",
  tabletCetirizinMini: "Cetirizin",
  tabletCetirizinGlobuli: "Globuli",
  globuliOrb: "Globuli",
  tabletVomex: "Vomex",
  tabletBuscopan: "Buscopan",
  tabletAntazida: "Antazida",
  tabletMagnesium: "Magnesium",
  viagraBlue: "Viagra",
  softgel: "Vitamin D",
  softgelOmega: "Omega-3",
  softgelImupret: "Imupret",
  softgelVitaminE: "Vitamin E",
  caplet: "Caplet",
  capletIbuprofen: "Ibuprofen",
  capletParacetamol: "Paracetamol",
  blisterStrip: "Blister",
  packAspirin: "Aspirin Pack",
  packIbuprofen: "Iboprofen Pack",
  packCetirizin: "Cetrizin Pack",
  packAntibiotika: "Antibiotika Pack",
  packInsulin: "Insulin Pack",
  packViagra: "Viagra Pack",
  packOmega3: "Omega-3 Pack",
  packTilidin: "Tilidin Pack",
  packPropofol: "Propofol Pack",
  packVomex: "Vomex Pack",
  packBuscopan: "Buscopan Pack",
  packImupret: "Imupret Pack",
  packBlister: "Blister Pack",
  packGlass: "Glass Pack",
  packGlobuli: "Globuli Pack",
  packSuperPill: "Super Pill"
};

function titleCaseToken(v) {
  const s = String(v || "");
  if (!s) return "";
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

function formatMedicationNameFromId(id) {
  const token = String(id || "")
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!token) return "";
  return token
    .split(/\s+/)
    .map((part) => {
      const upper = part.toUpperCase();
      if (upper === "D") return "D";
      if (upper === "E") return "E";
      if (upper === "OMEGA3") return "Omega-3";
      if (upper === "PACK") return "Pack";
      return titleCaseToken(part);
    })
    .join(" ");
}

function getMedicationName(type) {
  if (MEDICATION_NAME_BY_TYPE[type]) return MEDICATION_NAME_BY_TYPE[type];
  const def = assetSystem.getDefinitionByType(type);
  if (def?.label) return String(def.label);
  if (def?.id) return formatMedicationNameFromId(def.id);
  return formatMedicationNameFromId(type) || "Medikament";
}

function getScorePopupAnchor() {
  if (!scoreAnchorCache.dirty) {
    return { x: scoreAnchorCache.x, y: scoreAnchorCache.y };
  }
  const scoreBlock = scoreValue.closest(".hud-block");
  const scoreRect = (scoreBlock || scoreValue).getBoundingClientRect();
  const appRect = app.getBoundingClientRect();
  scoreAnchorCache.x = scoreRect.left - appRect.left + scoreRect.width * 0.14;
  scoreAnchorCache.y = scoreRect.top - appRect.top + scoreRect.height + 14;
  scoreAnchorCache.dirty = false;
  return { x: scoreAnchorCache.x, y: scoreAnchorCache.y };
}

function acquireScorePopupNode() {
  const node = scorePopupPool.pop() || document.createElement("span");
  if (!node.isConnected) scorePopupLayer.append(node);
  node.style.display = "block";
  scorePopupBusy.add(node);
  return node;
}

function releaseScorePopupNode(node) {
  if (!node || !scorePopupBusy.has(node)) return;
  scorePopupBusy.delete(node);
  node.textContent = "";
  node.className = "score-popup";
  node.style.display = "none";
  node.style.opacity = "0";
  if (node._anim) {
    node._anim.cancel();
    node._anim = null;
  }
  scorePopupPool.push(node);
  activeScorePopups = Math.max(0, activeScorePopups - 1);
}

function showScorePopup(points, label = "") {
  if (!game.running || points <= 0) return;
  const anchor = getScorePopupAnchor();
  const popup = acquireScorePopupNode();
  popup.className = label ? "score-popup score-popup-med" : "score-popup";
  popup.textContent = label ? `${label} +${points}` : `+${points}`;

  const stack = Math.min(activeScorePopups, 4);
  const driftX = rand(-10, 10);
  const rise = 30 + stack * 4;
  const dur = Math.round(560 + stack * 40);

  popup.style.left = `${anchor.x.toFixed(1)}px`;
  popup.style.top = `${(anchor.y + stack * 5).toFixed(1)}px`;
  popup.style.animation = "none";
  popup.style.opacity = "1";
  popup.style.transform = `translate3d(${driftX.toFixed(1)}px, 0, 0) scale(0.66)`;

  activeScorePopups += 1;
  if (popup._anim) popup._anim.cancel();
  const anim = popup.animate(
    [
      { opacity: 0, transform: `translate3d(${driftX.toFixed(1)}px, 0px, 0) scale(0.66)` },
      { opacity: 1, offset: 0.14, transform: `translate3d(${driftX.toFixed(1)}px, -6px, 0) scale(0.96)` },
      { opacity: 1, offset: 0.66, transform: `translate3d(${driftX.toFixed(1)}px, ${(-rise * 0.72).toFixed(1)}px, 0) scale(1.02)` },
      { opacity: 0, transform: `translate3d(${driftX.toFixed(1)}px, ${(-rise).toFixed(1)}px, 0) scale(1.08)` }
    ],
    {
      duration: dur,
      easing: "cubic-bezier(0.22, 0.85, 0.22, 1)",
      fill: "forwards"
    }
  );
  popup._anim = anim;
  anim.onfinish = () => {
    if (popup._anim !== anim) return;
    popup._anim = null;
    releaseScorePopupNode(popup);
  };
}

function showComboPopup(count) {
  if (!game.running || count < 2) return;
  if (!comboPopupEl || !comboPopupEl.isConnected) {
    comboPopupEl = document.createElement("span");
    comboPopupEl.className = "combo-popup";
    comboPopupLayer.append(comboPopupEl);
  }
  comboPopupEl.textContent = `${count}-PILLEN-KOMBO`;
  const centerX = game.width * 0.5;
  const centerY = game.height * 0.5;
  comboPopupEl.style.left = `${centerX.toFixed(1)}px`;
  comboPopupEl.style.top = `${centerY.toFixed(1)}px`;
  comboPopupEl.style.animation = "none";
  comboPopupEl.style.opacity = "1";
  comboPopupEl.style.transform = "translate(-50%, -50%) scale(0.62)";
  if (comboPopupAnim) comboPopupAnim.cancel();
  comboPopupAnim = comboPopupEl.animate(
    [
      { opacity: 0, transform: "translate(-50%, -50%) scale(0.62)" },
      { opacity: 1, offset: 0.14, transform: "translate(-50%, -50%) scale(1.17)" },
      { opacity: 1, offset: 0.8, transform: "translate(-50%, -50%) scale(1.02)" },
      { opacity: 0, transform: "translate(-50%, calc(-50% - 34px)) scale(0.95)" }
    ],
    {
      duration: 1080,
      easing: "cubic-bezier(0.16, 0.85, 0.23, 1)",
      fill: "forwards"
    }
  );
  comboPopupAnim.onfinish = () => {
    if (comboPopupAnim) {
      comboPopupEl.style.opacity = "0";
      comboPopupAnim = null;
    }
    activeComboPopups = 0;
  };
  activeComboPopups = 1;
}

function showBossArrivalPopup(name) {
  if (!game.running) return;
  const label = String(name || "").trim() || "Boss";
  game.bossArrivalText = `${label} taucht auf!`;
  game.bossArrivalTimer = 1.05;
}

function showBossRapidPopup(streak, mult, textOverride = "") {
  if (!game.running) return;
  const m = clamp(Number(mult) || 1, 1, 9);
  if (textOverride) {
    game.bossRapidText = String(textOverride);
  } else {
    const streakCount = Math.max(2, Math.floor(Number(streak) || 2));
    game.bossRapidText = `${streakCount}x BOSS-KOMBO  x${m.toFixed(1)}`;
  }
  game.bossRapidMult = m;
  game.bossRapidTimer = 0.72;
}

function getBossHitProfile(gapSec, prevStreak = 0) {
  const gap = Number(gapSec);
  if (!Number.isFinite(gap) || gap > 0.46) {
    return {
      streak: 1,
      multiplier: 1,
      damageBonus: 0
    };
  }

  let speedMult = 1.28;
  let streakGain = 0.95;
  let damageBonus = 0;

  if (gap <= 0.155) {
    speedMult = 2.35;
    streakGain = 1.38;
    damageBonus = 1;
  } else if (gap <= 0.215) {
    speedMult = 2.02;
    streakGain = 1.24;
    damageBonus = 1;
  } else if (gap <= 0.29) {
    speedMult = 1.62;
    streakGain = 1.08;
  }

  const streak = clamp((Number(prevStreak) || 0) + streakGain, 1, 12);
  const streakMult = 1 + Math.min(0.78, Math.max(0, streak - 1) * 0.085);
  const multiplier = clamp(speedMult * streakMult, 1, 3.4);
  return { streak, multiplier, damageBonus };
}

function clearScorePopups() {
  for (const node of scorePopupBusy) {
    if (node._anim) {
      node._anim.cancel();
      node._anim = null;
    }
    node.remove();
  }
  scorePopupBusy.clear();
  scorePopupPool.length = 0;
  scorePopupLayer.textContent = "";
  comboPopupLayer.textContent = "";
  bossPopupLayer.textContent = "";
  activeScorePopups = 0;
  activeComboPopups = 0;
  if (comboPopupAnim) {
    comboPopupAnim.cancel();
    comboPopupAnim = null;
  }
  if (comboPopupEl && comboPopupEl.isConnected) {
    comboPopupEl.remove();
  }
  comboPopupEl = null;
  game.bossArrivalTimer = 0;
  game.bossArrivalText = "";
  game.bossRapidTimer = 0;
  game.bossRapidText = "";
  game.bossRapidMult = 1;
  game.pendingScorePopup = 0;
  game.lastScorePopupAt = 0;
}

function flushScorePopupBatch(now = performance.now()) {
  if (game.pendingScorePopup <= 0) return;
  if (game.lastScorePopupAt > 0 && now - game.lastScorePopupAt < SCORE_POPUP_BATCH_INTERVAL_MS) return;
  showScorePopup(game.pendingScorePopup);
  game.pendingScorePopup = 0;
  game.lastScorePopupAt = now;
}

function addScore(points, options = {}) {
  const value = Math.max(0, Math.round(points));
  if (value <= 0) return;
  const label = String(options.label || "").trim();
  game.score += value;
  if (label) {
    showScorePopup(value, label);
    game.lastScorePopupAt = performance.now();
    return;
  }
  const heavyUiLoad = game.lowDetailMode || activeScorePopups >= 6 || activeComboPopups >= 4;
  if (heavyUiLoad) {
    game.pendingScorePopup += value;
    flushScorePopupBatch();
    return;
  }
  showScorePopup(value, label);
  game.lastScorePopupAt = performance.now();
}

function vibrateIfSupported(pattern) {
  if (typeof navigator === "undefined") return;
  const vibrate =
    navigator.vibrate ||
    navigator.webkitVibrate ||
    navigator.mozVibrate ||
    navigator.msVibrate;
  if (typeof vibrate !== "function") return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;

  const normalized = Array.isArray(pattern)
    ? pattern.map((n) => Math.max(0, Math.round(Number(n) || 0)))
    : Math.max(0, Math.round(Number(pattern) || 0));
  try {
    vibrate.call(navigator, normalized);
  } catch (_) {
    // Ignore unsupported haptics contexts.
  }
}

function drawApothekeLogo(x, y, size) {
  const baseW = 223;
  const baseH = 228;
  const s = size / baseW;

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.translate(-baseW / 2, -baseH / 2);

  // Red pharmacy "A" shape with inner cutouts.
  ctx.fillStyle = "#ee0016";
  ctx.beginPath();
  ctx.moveTo(111, 6);
  ctx.lineTo(177, 42);
  ctx.lineTo(177, 148);
  ctx.lineTo(223, 180);
  ctx.lineTo(191, 226);
  ctx.lineTo(134, 186);
  ctx.lineTo(134, 226);
  ctx.lineTo(89, 226);
  ctx.lineTo(89, 186);
  ctx.lineTo(32, 226);
  ctx.lineTo(0, 180);
  ctx.lineTo(53, 148);
  ctx.lineTo(53, 90);
  ctx.lineTo(0, 90);
  ctx.lineTo(0, 58);
  ctx.lineTo(53, 58);
  ctx.lineTo(53, 42);
  ctx.closePath();

  // Upper inner void.
  ctx.moveTo(111, 66);
  ctx.lineTo(140, 86);
  ctx.lineTo(140, 148);
  ctx.lineTo(111, 148);
  ctx.closePath();

  // Bottom center void.
  ctx.moveTo(89, 170);
  ctx.lineTo(134, 170);
  ctx.lineTo(134, 228);
  ctx.lineTo(89, 228);
  ctx.closePath();
  ctx.fill("evenodd");

  // White bowl line.
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 7;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(43, 104);
  ctx.lineTo(123, 104);
  ctx.stroke();

  // White bowl body.
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(52, 108);
  ctx.quadraticCurveTo(83, 136, 113, 108);
  ctx.closePath();
  ctx.fill();

  // Staff.
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(76, 171);
  ctx.lineTo(76, 112);
  ctx.moveTo(69, 171);
  ctx.lineTo(69, 112);
  ctx.stroke();

  // Snake curve.
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(47, 104);
  ctx.bezierCurveTo(49, 77, 61, 64, 83, 66);
  ctx.bezierCurveTo(99, 68, 107, 81, 110, 94);
  ctx.bezierCurveTo(111, 103, 102, 109, 90, 113);
  ctx.bezierCurveTo(80, 116, 77, 124, 84, 131);
  ctx.bezierCurveTo(92, 139, 99, 143, 98, 152);
  ctx.bezierCurveTo(97, 162, 85, 166, 72, 171);
  ctx.stroke();

  // Snake head.
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(106, 82);
  ctx.lineTo(112, 88);
  ctx.lineTo(106, 91);
  ctx.closePath();
  ctx.fill();

  // Base.
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(72, 183, 16, Math.PI, 0);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(56, 190);
  ctx.lineTo(89, 190);
  ctx.stroke();
  ctx.restore();
}

function drawIntroScene(time, tRaw) {
  const t = Math.max(0, tRaw);
  const approach = easeInOut(t / 2.35);
  const doorOpen = easeInOut((t - 1.8) / 0.95);
  const fadeToGame = easeInOut((t - 3.05) / 0.58);
  const zoom = 1 + approach * 0.26;

  const bg = ctx.createLinearGradient(0, 0, 0, game.height);
  bg.addColorStop(0, "#102a44");
  bg.addColorStop(1, "#081728");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, game.width, game.height);

  ctx.save();
  ctx.translate(game.width / 2, game.height * 0.56);
  ctx.scale(zoom, zoom);
  ctx.translate(-game.width / 2, -game.height * 0.56);

  const groundY = game.height * 0.79;
  ctx.fillStyle = "#0c2438";
  ctx.fillRect(0, groundY, game.width, game.height - groundY);
  ctx.fillStyle = "rgba(142, 190, 226, 0.18)";
  ctx.fillRect(0, groundY, game.width, 4);

  const bW = Math.min(game.width * 0.7, 480);
  const bH = Math.min(game.height * 0.5, 420);
  const bx = (game.width - bW) / 2;
  const by = groundY - bH;

  const roofH = bH * 0.16;
  const roofGrad = ctx.createLinearGradient(0, by, 0, by + roofH);
  roofGrad.addColorStop(0, "#518dbb");
  roofGrad.addColorStop(1, "#3f739d");
  ctx.fillStyle = roofGrad;
  ctx.beginPath();
  ctx.moveTo(bx + bW * 0.04, by);
  ctx.lineTo(bx + bW * 0.96, by);
  ctx.lineTo(bx + bW, by + roofH);
  ctx.lineTo(bx, by + roofH);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "rgba(206, 233, 251, 0.36)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const titleBarX = bx + bW * 0.08;
  const titleBarY = by + roofH * 0.14;
  const titleBarW = bW * 0.84;
  const titleBarH = roofH * 0.56;
  const titleBarGrad = ctx.createLinearGradient(0, titleBarY, 0, titleBarY + titleBarH);
  titleBarGrad.addColorStop(0, "rgba(105, 164, 213, 0.78)");
  titleBarGrad.addColorStop(1, "rgba(73, 130, 179, 0.74)");
  ctx.fillStyle = titleBarGrad;
  ctx.beginPath();
  ctx.roundRect(titleBarX, titleBarY, titleBarW, titleBarH, 12);
  ctx.fill();
  ctx.strokeStyle = "rgba(208, 235, 253, 0.38)";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const introHeadRec = ensureBossImageRecord(INTRO_MICHELLE_HEAD_ASSET);
  const headReady = Boolean(introHeadRec?.ready && introHeadRec.img?.naturalWidth > 0 && introHeadRec.img?.naturalHeight > 0);
  let headFrontData = null;
  if (headReady) {
    const ar = introHeadRec.img.naturalWidth / introHeadRec.img.naturalHeight;
    const plateW = Math.max(54, bW * 0.14);
    const plateH = Math.max(92, bH * 0.26);
    const plateX = bx + bW * 0.865 - plateW * 0.5;
    const plateY = by + roofH * 0.03;

    // Keep only hanger lines, no blue backing plate behind the head.
    ctx.save();
    ctx.strokeStyle = "rgba(204, 232, 252, 0.52)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(plateX + plateW * 0.22, by + roofH * 0.02);
    ctx.lineTo(plateX + plateW * 0.22, plateY + 8);
    ctx.moveTo(plateX + plateW * 0.78, by + roofH * 0.02);
    ctx.lineTo(plateX + plateW * 0.78, plateY + 8);
    ctx.stroke();
    ctx.restore();

    const headH = plateH * 0.96;
    const headW = headH * ar;
    const headCx = plateX + plateW * 0.5;
    const headCy = plateY + plateH * 0.5;
    headFrontData = {
      x: headCx - headW / 2,
      y: headCy - headH / 2,
      w: headW,
      h: headH
    };
  }

  ctx.fillStyle = "rgba(230, 244, 255, 0.96)";
  ctx.font = `${Math.floor(Math.max(16, bW * 0.062))}px Trebuchet MS`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const titleX = titleBarX + Math.max(10, titleBarW * 0.03);
  const titleY = titleBarY + titleBarH * 0.52;
  ctx.fillText("Michelle's Apotheke", titleX, titleY);

  const awningY = by + roofH;
  const awningH = bH * 0.14;
  ctx.fillStyle = "#4f7ea0";
  ctx.fillRect(bx, awningY, bW, awningH * 0.72);
  const stripeCount = 10;
  for (let i = 0; i < stripeCount; i += 1) {
    const sx = bx + (i * bW) / stripeCount;
    const sw = bW / stripeCount;
    ctx.fillStyle = i % 2 === 0 ? "#e28a92" : "#5d8bad";
    ctx.beginPath();
    ctx.moveTo(sx, awningY + awningH * 0.7);
    ctx.lineTo(sx + sw, awningY + awningH * 0.7);
    ctx.lineTo(sx + sw * 0.86, awningY + awningH);
    ctx.lineTo(sx + sw * 0.14, awningY + awningH);
    ctx.closePath();
    ctx.fill();
  }
  ctx.strokeStyle = "rgba(167, 209, 236, 0.42)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(bx, awningY + awningH * 0.72);
  ctx.lineTo(bx + bW, awningY + awningH * 0.72);
  ctx.stroke();

  const facadeY = awningY + awningH;
  const facadeH = groundY - facadeY;
  ctx.fillStyle = "#2a5173";
  ctx.fillRect(bx, facadeY, bW, facadeH);
  ctx.strokeStyle = "rgba(166, 206, 232, 0.7)";
  ctx.lineWidth = 2;
  ctx.strokeRect(bx, facadeY, bW, facadeH);

  const winW = bW * 0.36;
  const winH = facadeH * 0.48;
  const winX = bx + bW * 0.1;
  const winY = facadeY + facadeH * 0.18;
  ctx.fillStyle = "#2f648a";
  ctx.fillRect(winX, winY, winW, winH);
  ctx.fillStyle = "rgba(158, 214, 242, 0.56)";
  ctx.fillRect(winX + 6, winY + 6, winW - 12, winH - 12);
  ctx.strokeStyle = "rgba(219, 241, 253, 0.66)";
  ctx.lineWidth = 1.4;
  ctx.strokeRect(winX + 6, winY + 6, winW - 12, winH - 12);

  const innerWinX = winX + 6;
  const innerWinY = winY + 6;
  const innerWinW = winW - 12;
  const innerWinH = winH - 12;
  ctx.save();
  ctx.beginPath();
  ctx.rect(innerWinX, innerWinY, innerWinW, innerWinH);
  ctx.clip();

  for (let r = 0; r < 3; r += 1) {
    const sy = innerWinY + 28 + r * (innerWinH * 0.24);
    ctx.fillStyle = "rgba(127, 180, 213, 0.45)";
    ctx.fillRect(winX + 10, sy, winW - 20, 3);
    for (let i = 0; i < 4; i += 1) {
      const ix = winX + 14 + i * ((winW - 30) / 3.8);
      const ih = 10 + ((i + r + Math.floor(time * 0.0014)) % 3) * 3;
      const itemTop = Math.max(innerWinY + 8, sy - ih);
      const itemHeight = Math.max(6, Math.min(ih, innerWinY + innerWinH - 3 - itemTop));
      ctx.fillStyle = "rgba(232, 245, 252, 0.8)";
      ctx.beginPath();
      ctx.roundRect(ix, itemTop, 10, itemHeight, 2);
      ctx.fill();
    }
  }
  ctx.restore();

  const doorW = bW * 0.26;
  const doorH = facadeH * 0.62;
  const doorX = bx + bW * 0.62;
  const doorY = facadeY + facadeH - doorH;
  ctx.fillStyle = "#2c638a";
  ctx.fillRect(doorX, doorY, doorW, doorH);

  const panelGap = doorW * 0.05;
  const panelW = (doorW - panelGap) / 2;
  const shift = panelW * 0.88 * doorOpen;
  ctx.fillStyle = "#69a8cc";
  ctx.fillRect(doorX - shift, doorY + 4, panelW, doorH - 8);
  ctx.fillRect(doorX + panelW + panelGap + shift, doorY + 4, panelW, doorH - 8);
  ctx.fillStyle = "rgba(208, 231, 245, 0.48)";
  ctx.fillRect(doorX + 4 - shift * 0.35, doorY + 10, panelW * 0.16, doorH - 20);
  ctx.fillRect(doorX + panelW + panelGap + panelW * 0.8 + shift * 0.35, doorY + 10, panelW * 0.16, doorH - 20);

  const introApothekeRec = ensureBossImageRecord(INTRO_APOTHEKE_ASSET);
  const signCx = doorX + doorW * 0.5;
  if (introApothekeRec?.ready && introApothekeRec.img?.naturalWidth > 0 && introApothekeRec.img?.naturalHeight > 0) {
    const ar = introApothekeRec.img.naturalWidth / introApothekeRec.img.naturalHeight;
    const signH = Math.max(52, bW * 0.19);
    const signW = signH * ar;
    const signCy = doorY - signH * 0.58;
    ctx.save();
    ctx.shadowColor = "rgba(6, 18, 33, 0.35)";
    ctx.shadowBlur = 8;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 1;
    ctx.drawImage(introApothekeRec.img, signCx - signW / 2, signCy - signH / 2, signW, signH);
    ctx.restore();
  } else {
    const signSize = Math.max(38, bW * 0.17);
    const signCy = doorY - signSize * 0.52;
    drawApothekeLogo(signCx, signCy, signSize);
  }

  const treeY = groundY;
  for (const tx of [bx - bW * 0.09, bx + bW + bW * 0.07]) {
    ctx.fillStyle = "#3a6f95";
    ctx.fillRect(tx, treeY - 36, 3, 36);
    ctx.fillStyle = "#35b39a";
    ctx.beginPath();
    ctx.ellipse(tx + 1.5, treeY - 40, 18, 24, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  const lightA = clamp((doorOpen - 0.08) * 1.2, 0, 1);
  if (lightA > 0) {
    const beam = ctx.createRadialGradient(doorX + doorW / 2, doorY + doorH * 0.5, 14, doorX + doorW / 2, doorY + doorH * 0.5, bW * 0.74);
    beam.addColorStop(0, `rgba(123, 202, 255, ${0.24 * lightA})`);
    beam.addColorStop(1, "rgba(123, 202, 255, 0)");
    ctx.fillStyle = beam;
    ctx.fillRect(bx - 40, facadeY - 20, bW + 80, facadeH + 120);
  }

  if (headFrontData && introHeadRec?.img) {
    ctx.save();
    ctx.shadowColor = "rgba(8, 21, 36, 0.52)";
    ctx.shadowBlur = 13;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 3;
    ctx.drawImage(introHeadRec.img, headFrontData.x, headFrontData.y, headFrontData.w, headFrontData.h);
    ctx.restore();
  }

  ctx.restore();

  if (fadeToGame > 0) {
    ctx.fillStyle = `rgba(7, 22, 38, ${fadeToGame * 0.88})`;
    ctx.fillRect(0, 0, game.width, game.height);
  }

  // Intro doubles as loading screen: show progress bar and status.
  if (introLoadState.active) {
    const padX = Math.max(22, game.width * 0.08);
    const barW = Math.min(game.width - padX * 2, 380);
    const barH = 10;
    const barX = (game.width - barW) / 2;
    const barY = Math.max(16, game.height * 0.035 + (typeof window !== "undefined" ? (window.visualViewport ? 4 : 0) : 0));
    const target = clamp(introLoadState.progress, 0, 1);
    if (introLoadState.lastRenderAt <= 0) {
      introLoadState.lastRenderAt = time;
      introLoadState.visualProgress = target;
    }
    const dtMs = clamp(time - introLoadState.lastRenderAt, 0, 80);
    introLoadState.lastRenderAt = time;
    const tau = introLoadState.done && target >= 1 ? 85 : 180;
    const blend = 1 - Math.exp(-dtMs / tau);
    introLoadState.visualProgress += (target - introLoadState.visualProgress) * blend;
    if (target - introLoadState.visualProgress < 0.001) introLoadState.visualProgress = target;
    const p = clamp(introLoadState.visualProgress, 0, 1);
    const pulse = 0.42 + Math.sin(time * 0.006) * 0.18;

    ctx.save();
    ctx.fillStyle = "rgba(9, 27, 45, 0.7)";
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 999);
    ctx.fill();

    const fillGrad = ctx.createLinearGradient(barX, barY, barX + barW, barY);
    fillGrad.addColorStop(0, "rgba(108, 223, 255, 0.95)");
    fillGrad.addColorStop(1, "rgba(157, 244, 255, 0.95)");
    ctx.fillStyle = fillGrad;
    ctx.shadowColor = `rgba(108, 223, 255, ${0.45 + pulse * 0.25})`;
    ctx.shadowBlur = 8 + pulse * 6;
    ctx.beginPath();
    ctx.roundRect(barX, barY, Math.max(2, barW * p), barH, 999);
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.strokeStyle = "rgba(170, 231, 255, 0.52)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 999);
    ctx.stroke();

    ctx.fillStyle = "rgba(229, 244, 255, 0.9)";
    ctx.font = `${Math.max(11, Math.floor(game.width * 0.028))}px Trebuchet MS`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const pct = Math.round(p * 100);
    ctx.fillText(`${introLoadState.text} ${pct}%`, game.width * 0.5, barY + barH + 7);
    ctx.restore();
  }
}

function showStartScreen() {
  game.running = false;
  game.introRunning = false;
  app.classList.remove("playing");
  app.classList.add("show-start-best");
  startScreen.classList.add("visible");
  gameOverScreen.classList.remove("visible");
  setHudVisible(false);
  if (startBest) startBest.textContent = String(game.best);
  drawBackground(performance.now());
}

function playIntro(onComplete = showStartScreen) {
  game.running = false;
  game.introRunning = true;
  game.introStart = performance.now();
  introLoadState.lastRenderAt = 0;
  introLoadState.visualProgress = clamp(introLoadState.progress, 0, 1);
  if (game.introRaf) cancelAnimationFrame(game.introRaf);
  app.classList.remove("playing");
  app.classList.remove("show-start-best");
  startScreen.classList.remove("visible");
  gameOverScreen.classList.remove("visible");
  setHudVisible(false);

  const step = (time) => {
    if (!game.introRunning) return;
    const t = (time - game.introStart) / 1000;
    drawIntroScene(time, Math.min(t, INTRO_TIMELINE_DURATION_SEC));
    const introMinReached = t >= INTRO_MIN_DURATION_SEC;
    const timelineReached = t >= INTRO_TIMELINE_DURATION_SEC;
    if (introMinReached && introLoadState.done && timelineReached) {
      game.introRunning = false;
      onComplete();
      return;
    }
    game.introRaf = requestAnimationFrame(step);
  };
  game.introRaf = requestAnimationFrame(step);
}

function createBurst(x, y, color, count = 10, force = 1) {
  if (game.particles.length >= MAX_PARTICLES) return;
  const freeSlots = Math.max(0, MAX_PARTICLES - game.particles.length);
  const loadFactor = game.lowDetailMode ? 0.45 : game.particles.length > MAX_PARTICLES * 0.66 ? 0.62 : 1;
  const scaledCount = Math.max(1, Math.round(count * loadFactor));
  const spawnCount = Math.min(scaledCount, freeSlots);
  if (spawnCount <= 0) return;

  for (let i = 0; i < spawnCount; i += 1) {
    const a = rand(0, Math.PI * 2);
    const speed = rand(40, 280) * force;
    const p = acquireParticle();
    p.x = x;
    p.y = y;
    p.vx = Math.cos(a) * speed;
    p.vy = Math.sin(a) * speed;
    p.life = rand(0.24, 0.45);
    p.maxLife = p.life;
    p.radius = rand(2, 6);
    p.color = color;
    game.particles.push(p);
  }
}

function spawnSlicedFragments(o, x1, y1, x2, y2, options = {}) {
  const {
    cutLevel = 0,
    sizeScale = 1,
    driftScale = 1,
    lifeScale = 1,
    shardScale = 1,
    shardCountScale = 1,
    generateShards = ENABLE_FRAGMENT_SHARDS
  } = options;
  const slashDx = x2 - x1;
  const slashDy = y2 - y1;
  const slashLen = Math.max(1, Math.hypot(slashDx, slashDy));
  const tx = slashDx / slashLen;
  const ty = slashDy / slashLen;
  const nx = -ty;
  const ny = tx;
  const cfg = SLICE_CONFIG_RUNTIME[o.type] || SLICE_CONFIG_RUNTIME.capsule || SLICE_CONFIG.capsule;
  const baseSize = o.size * sizeScale;
  const nowTs = performance.now();
  const hit = closestPointOnSegment(o.x, o.y, x1, y1, x2, y2);
  const relWX = hit.x - o.x;
  const relWY = hit.y - o.y;
  const cosA = Math.cos(-o.angle);
  const sinA = Math.sin(-o.angle);
  const hitLocalX = relWX * cosA - relWY * sinA;
  const hitLocalY = relWX * sinA + relWY * cosA;
  const cutNX = nx * cosA - ny * sinA;
  const cutNY = nx * sinA + ny * cosA;
  const maxOffset = baseSize * 0.58;
  const cutOffset = clamp(hitLocalX * cutNX + hitLocalY * cutNY, -maxOffset, maxOffset);
  const splitOffset = Math.max(baseSize * 0.18, baseSize * cfg.split);
  const centerBias = cutOffset * 0.2;
  const sideSeparation = splitOffset + Math.abs(cutOffset) * 0.14;

  for (const side of [-1, 1]) {
    const drift = rand(cfg.driftMin, cfg.driftMax) * driftScale;
    const lifeLoadScale = game.lowDetailMode ? 0.78 : 1;
    const life = rand(cfg.lifeMin, cfg.lifeMax) * lifeScale * lifeLoadScale;
    const pieceOffset = centerBias + side * sideSeparation;
    game.fragments.push({
      type: o.type,
      fragmentClass: "main",
      x: o.x + nx * pieceOffset,
      y: o.y + ny * pieceOffset,
      vx: o.vx + nx * drift * side + tx * rand(30, 95),
      vy: o.vy + ny * drift * side + ty * rand(14, 75) - rand(70, 155),
      angle: o.angle + side * rand(0.03, 0.12),
      rot: side * rand(cfg.rotMin, cfg.rotMax),
      size: baseSize,
      cutLevel,
      cutNX,
      cutNY,
      cutOffset,
      side,
      life,
      maxLife: life,
      bornAt: nowTs,
      recutLockUntil: nowTs + RECUT_NEW_FRAGMENT_LOCK_MS,
      gravityScale: cfg.gravityScale,
      wobbleAmp: rand(0.04, 0.1),
      wobbleSpeed: rand(8, 13),
      wobblePhase: rand(0, Math.PI * 2)
    });
  }

  if (generateShards) {
    const shardCount = Math.max(1, Math.round(cfg.shards * shardCountScale));
    for (let i = 0; i < shardCount; i += 1) {
      const side = i % 2 === 0 ? 1 : -1;
      const a = rand(-0.45, 0.45);
      const sx = nx * Math.cos(a) - tx * Math.sin(a);
      const sy = ny * Math.cos(a) - ty * Math.sin(a);
      const life = rand(0.55, 0.95) * lifeScale;
      game.fragments.push({
        type: o.type,
        fragmentClass: "shard",
        x: o.x + sx * rand(4, 10),
        y: o.y + sy * rand(4, 10),
        vx: o.vx + sx * rand(180, 320) * side,
        vy: o.vy + sy * rand(130, 260) * side - rand(40, 110),
        angle: rand(0, Math.PI * 2),
        rot: side * rand(5.5, 9.5),
        size: baseSize * shardScale * rand(0.14, 0.24),
        cutLevel,
        side,
        life,
        maxLife: life,
        bornAt: nowTs,
        recutLockUntil: nowTs + RECUT_NEW_FRAGMENT_LOCK_MS,
        gravityScale: cfg.gravityScale * 1.08,
        wobbleAmp: rand(0.02, 0.06),
        wobbleSpeed: rand(10, 16),
        wobblePhase: rand(0, Math.PI * 2)
      });
    }
  }

  if (game.fragments.length > MAX_FRAGMENTS) {
    game.fragments.splice(0, game.fragments.length - MAX_FRAGMENTS);
  }
}

function recutFragment(fragment, x1, y1, x2, y2) {
  const nextLevel = (fragment.cutLevel || 0) + 1;
  const temp = {
    type: fragment.type,
    x: fragment.x,
    y: fragment.y,
    vx: fragment.vx,
    vy: fragment.vy,
    angle: fragment.angle,
    size: fragment.size
  };
  spawnSlicedFragments(temp, x1, y1, x2, y2, {
    cutLevel: nextLevel,
    sizeScale: 0.72,
    driftScale: 0.88,
    lifeScale: 0.78,
    shardScale: 0.6,
    shardCountScale: 0.35,
    generateShards: false
  });
}

function createShockwave(x, y, color, startR, endR, duration, width, delay = 0) {
  const fx = acquireEffect();
  fx.type = "shockwave";
  fx.x = x;
  fx.y = y;
  fx.color = color;
  fx.startR = startR;
  fx.endR = endR;
  fx.width = width;
  fx.life = duration;
  fx.maxLife = duration;
  fx.delay = delay;
  game.effects.push(fx);
}

function triggerPillHitFeedback(x, y, size = 26) {
  if (game.effects.length >= PILL_HIT_FEEDBACK_MAX_ACTIVE) return;
  const baseR = Math.max(5, size * 0.2);
  const fx = acquireEffect();
  fx.type = "pillHit";
  fx.x = x;
  fx.y = y;
  fx.startR = baseR;
  fx.endR = baseR + 8;
  fx.life = PILL_HIT_FEEDBACK_DURATION;
  fx.maxLife = PILL_HIT_FEEDBACK_DURATION;
  fx.delay = 0;
  game.effects.push(fx);
}

function triggerBossDefeatFx(x, y) {
  createBurst(x, y, "#fff7d1", 80, 2.5);
  createBurst(x, y, "#ffd596", 54, 2.1);
  createBurst(x, y, "#ff9a86", 38, 1.8);

  for (let i = 0; i < 10; i += 1) {
    const a = (i / 10) * Math.PI * 2;
    const rx = x + Math.cos(a) * rand(18, 42);
    const ry = y + Math.sin(a) * rand(18, 42);
    createBurst(rx, ry, "#ffe4ad", 14, 1.45);
  }

  createShockwave(x, y, "#fff2b7", 10, Math.min(game.width, game.height) * 0.34, 0.44, 15, 0);
  createShockwave(x, y, "#ffcf8f", 10, Math.min(game.width, game.height) * 0.5, 0.58, 10, 0.08);
  createShockwave(x, y, "#ff9e86", 10, Math.min(game.width, game.height) * 0.64, 0.72, 7, 0.16);

  game.flashTimer = 0.55;
  game.flashPower = 1.22;
  game.shakeTimer = 0.68;
  game.shakePower = 22;
}

function triggerBossTimeoutFx(x, y) {
  createBurst(x, y, "#b9d9f1", 26, 1.12);
  createBurst(x, y, "#7cb5dc", 14, 0.95);
  createShockwave(x, y, "#8cc4e9", 8, Math.min(game.width, game.height) * 0.24, 0.34, 6, 0);
}

function triggerSpecialPackHitFx(x, y, packType) {
  const bonus = getBonusSpecialPackReward(packType);
  const profile = bonus || getFrenzyProfile(packType);
  createBurst(x, y, profile.tint, 34, 1.55);
  createBurst(x, y, "#fff7cf", 22, 1.2);
  createShockwave(x, y, profile.glow, 8, Math.min(game.width, game.height) * 0.32, 0.46, 11, 0);
  createShockwave(x, y, "#fff5d7", 8, Math.min(game.width, game.height) * 0.5, 0.62, 8, 0.08);
  if (bonus) {
    createBurst(x, y, profile.glow, 52, 2.1);
    createShockwave(x, y, profile.glow, 9, Math.min(game.width, game.height) * 0.64, 0.78, 12, 0.1);
  }
  game.flashTimer = Math.max(game.flashTimer, 0.36);
  game.flashPower = Math.max(game.flashPower, bonus ? 1.22 : 1.02);
  game.shakeTimer = Math.max(game.shakeTimer, bonus ? 0.32 : 0.22);
  game.shakePower = Math.max(game.shakePower, bonus ? 10.5 : 8);
}

function drawCapsule(o) {
  drawColorCapsule(o, "#f9f9ff", "#6fc0ff");
}

function drawColorCapsule(o, leftColor, rightColor) {
  const w = o.size * 2.2;
  const h = o.size * 1.1;
  const r = h / 2;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);

  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, r);
  ctx.fillStyle = "#f7fbff";
  ctx.fill();

  // Hard split between both halves, no soft blend in the center.
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, r);
  ctx.clip();
  ctx.fillStyle = leftColor;
  ctx.fillRect(-w / 2 - 1, -h / 2 - 1, w / 2 + 1, h + 2);
  ctx.fillStyle = rightColor;
  ctx.fillRect(0, -h / 2 - 1, w / 2 + 1, h + 2);

  // Slight top gloss to make shell feel plastic.
  const gloss = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  gloss.addColorStop(0, "rgba(255,255,255,0.44)");
  gloss.addColorStop(0.28, "rgba(255,255,255,0.18)");
  gloss.addColorStop(0.55, "rgba(255,255,255,0)");
  gloss.addColorStop(1, "rgba(0,0,0,0.08)");
  ctx.fillStyle = gloss;
  ctx.fillRect(-w / 2 - 1, -h / 2 - 1, w + 2, h + 2);
  ctx.restore();

  // Center seam ring and tiny bevel for hard capsule edge.
  ctx.fillStyle = "rgba(255,255,255,0.22)";
  ctx.fillRect(-w * 0.012, -h * 0.44, w * 0.024, h * 0.88);
  ctx.strokeStyle = "rgba(53, 83, 119, 0.32)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(0, -h * 0.46);
  ctx.lineTo(0, h * 0.46);
  ctx.stroke();

  // Specular reflections.
  ctx.fillStyle = "rgba(255,255,255,0.68)";
  ctx.beginPath();
  ctx.roundRect(-w * 0.38, -h * 0.27, w * 0.28, h * 0.16, h * 0.08);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.44)";
  ctx.beginPath();
  ctx.roundRect(w * 0.1, -h * 0.22, w * 0.24, h * 0.13, h * 0.07);
  ctx.fill();

  ctx.strokeStyle = "rgba(255,255,255,0.74)";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, r);
  ctx.stroke();
  ctx.strokeStyle = "rgba(40,70,102,0.34)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 0.6, -h / 2 + 0.6, w - 1.2, h - 1.2, r - 0.6);
  ctx.stroke();
  ctx.restore();
}

function drawTablet(o) {
  drawColorTablet(o, "#edf3ff", "rgba(124,152,196,0.85)");
}

function drawColorTablet(o, brightColor, edgeColor) {
  const r = o.size;
  const ry = r * 0.84;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);

  // Base body.
  ctx.beginPath();
  ctx.ellipse(0, 0, r, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = brightColor;
  ctx.fill();

  // Plastic bevel/rim.
  const rim = ctx.createLinearGradient(0, -ry, 0, ry);
  rim.addColorStop(0, "rgba(255,255,255,0.75)");
  rim.addColorStop(0.46, "rgba(255,255,255,0.08)");
  rim.addColorStop(1, "rgba(30,56,89,0.22)");
  ctx.strokeStyle = rim;
  ctx.lineWidth = Math.max(1.6, r * 0.1);
  ctx.beginPath();
  ctx.ellipse(0, 0, r - 0.2, ry - 0.2, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Top light and bottom shadow for more depth.
  const topSheen = ctx.createLinearGradient(0, -ry, 0, ry);
  topSheen.addColorStop(0, "rgba(255,255,255,0.52)");
  topSheen.addColorStop(0.42, "rgba(255,255,255,0)");
  topSheen.addColorStop(1, "rgba(0,0,0,0.12)");
  ctx.fillStyle = topSheen;
  ctx.beginPath();
  ctx.ellipse(0, 0, r - 0.6, ry - 0.6, 0, 0, Math.PI * 2);
  ctx.fill();

  // Slightly embossed score line.
  ctx.strokeStyle = "rgba(255,255,255,0.58)";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(-r * 0.68, 0);
  ctx.lineTo(r * 0.68, 0);
  ctx.stroke();
  ctx.strokeStyle = "rgba(44,74,110,0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-r * 0.67, r * 0.04);
  ctx.lineTo(r * 0.67, r * 0.04);
  ctx.stroke();

  ctx.strokeStyle = edgeColor;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.ellipse(0, 0, r - 0.9, ry - 0.9, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "rgba(255,255,255,0.62)";
  ctx.beginPath();
  ctx.ellipse(-r * 0.26, -ry * 0.3, r * 0.22, ry * 0.14, -0.25, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawGlobuliOrb(o) {
  const r = o.size;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle * 0.25);

  const bodyGrad = ctx.createRadialGradient(-r * 0.28, -r * 0.34, r * 0.2, 0, 0, r);
  bodyGrad.addColorStop(0, "#f6fbff");
  bodyGrad.addColorStop(0.26, "#e3f2ff");
  bodyGrad.addColorStop(0.62, "#b7d8ff");
  bodyGrad.addColorStop(1, "#6fa5de");
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(210, 234, 255, 0.88)";
  ctx.lineWidth = Math.max(1, r * 0.12);
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(1, r - 0.6), 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "rgba(255,255,255,0.72)";
  ctx.beginPath();
  ctx.ellipse(-r * 0.34, -r * 0.3, r * 0.28, r * 0.18, -0.55, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawViagraBlue(o) {
  const w = o.size * 1.74;
  const h = o.size * 1.06;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, h * 0.42);
  const grad = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  grad.addColorStop(0, "#8bc3ff");
  grad.addColorStop(0.48, "#4f93f1");
  grad.addColorStop(1, "#2d6fcb");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.beginPath();
  ctx.roundRect(-w * 0.36, -h * 0.26, w * 0.48, h * 0.17, h * 0.08);
  ctx.fill();
  ctx.fillStyle = "rgba(22, 57, 112, 0.22)";
  ctx.fillRect(-w * 0.41, h * 0.12, w * 0.82, h * 0.17);
  ctx.strokeStyle = "rgba(198, 228, 255, 0.86)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.strokeStyle = "rgba(31, 63, 116, 0.42)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function drawBlister(o) {
  const w = o.size * 2.2;
  const h = o.size * 1.4;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);
  const base = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  base.addColorStop(0, "#f5fbff");
  base.addColorStop(0.52, "#c8e1f6");
  base.addColorStop(1, "#8fb7d9");
  ctx.fillStyle = base;
  ctx.strokeStyle = "rgba(166, 201, 226, 0.9)";
  ctx.lineWidth = 1.9;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, 8);
  ctx.fill();
  ctx.stroke();

  // Top highlight strip for plastic/glass coating.
  const topSheen = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  topSheen.addColorStop(0, "rgba(255,255,255,0.62)");
  topSheen.addColorStop(0.32, "rgba(255,255,255,0.1)");
  topSheen.addColorStop(1, "rgba(36,72,108,0.16)");
  ctx.fillStyle = topSheen;
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 1.4, -h / 2 + 1.4, w - 2.8, h - 2.8, 7);
  ctx.fill();

  // Edge rim.
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 1.6, -h / 2 + 1.5, w - 3.2, h * 0.22, 6);
  ctx.stroke();

  for (let i = -1; i <= 1; i += 1) {
    const cx = i * (w / 3.3);
    const bubble = ctx.createRadialGradient(cx - h * 0.06, -h * 0.08, h * 0.04, cx, 0, h * 0.28);
    bubble.addColorStop(0, "rgba(255,255,255,0.95)");
    bubble.addColorStop(0.5, "rgba(214,235,250,0.78)");
    bubble.addColorStop(1, "rgba(123,171,208,0.58)");
    ctx.fillStyle = bubble;
    ctx.beginPath();
    ctx.arc(cx, 0, h * 0.26, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(153, 193, 222, 0.7)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = "rgba(255,255,255,0.46)";
    ctx.beginPath();
    ctx.ellipse(cx - h * 0.07, -h * 0.08, h * 0.1, h * 0.07, -0.25, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawSoftgel(o) {
  const w = o.size * 1.7;
  const h = o.size * 1.02;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);
  const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  grad.addColorStop(0, "#ffe9a4");
  grad.addColorStop(1, "#ff8a56");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.72)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.38)";
  ctx.beginPath();
  ctx.ellipse(-w * 0.16, -h * 0.11, w * 0.16, h * 0.16, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawOmegaSoftgel(o) {
  const w = o.size * 1.72;
  const h = o.size * 1.04;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);
  const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  grad.addColorStop(0, "#f3c98a");
  grad.addColorStop(0.5, "#c8854b");
  grad.addColorStop(1, "#7d4b2c");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 220, 166, 0.78)";
  ctx.lineWidth = 1.9;
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.32)";
  ctx.beginPath();
  ctx.ellipse(-w * 0.16, -h * 0.12, w * 0.15, h * 0.15, -0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(92, 52, 28, 0.2)";
  ctx.beginPath();
  ctx.ellipse(w * 0.1, h * 0.12, w * 0.22, h * 0.12, 0.25, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawCaplet(o) {
  const w = o.size * 2.35;
  const h = o.size * 0.92;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, h / 2);
  const grad = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  grad.addColorStop(0, "#f7fcff");
  grad.addColorStop(0.52, "#dcefff");
  grad.addColorStop(1, "#b8d9f1");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.52)";
  ctx.beginPath();
  ctx.roundRect(-w * 0.34, -h * 0.24, w * 0.5, h * 0.16, h * 0.08);
  ctx.fill();
  ctx.strokeStyle = "rgba(148, 185, 210, 0.85)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.strokeStyle = "rgba(130, 170, 195, 0.85)";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(0, -h * 0.32);
  ctx.lineTo(0, h * 0.32);
  ctx.stroke();
  ctx.restore();
}

function drawIbuprofenCaplet(o) {
  const w = o.size * 2.35;
  const h = o.size * 0.92;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, h / 2);
  const grad = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  grad.addColorStop(0, "#fff2e2");
  grad.addColorStop(0.56, "#efc79f");
  grad.addColorStop(1, "#ca9366");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.5)";
  ctx.beginPath();
  ctx.roundRect(-w * 0.32, -h * 0.23, w * 0.46, h * 0.15, h * 0.07);
  ctx.fill();
  ctx.strokeStyle = "rgba(211, 162, 118, 0.84)";
  ctx.lineWidth = 1.7;
  ctx.stroke();
  ctx.strokeStyle = "rgba(164, 113, 71, 0.8)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(0, -h * 0.3);
  ctx.lineTo(0, h * 0.3);
  ctx.stroke();
  ctx.restore();
}

function drawBlisterStrip(o) {
  const w = o.size * 2.28;
  const h = o.size * 1.2;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);
  const base = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  base.addColorStop(0, "#f1f9ff");
  base.addColorStop(0.5, "#c4ddf1");
  base.addColorStop(1, "#83add0");
  ctx.fillStyle = base;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, 10);
  ctx.fill();
  ctx.strokeStyle = "rgba(157, 195, 223, 0.88)";
  ctx.lineWidth = 1.9;
  ctx.stroke();

  const skin = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  skin.addColorStop(0, "rgba(255,255,255,0.58)");
  skin.addColorStop(0.34, "rgba(255,255,255,0.1)");
  skin.addColorStop(1, "rgba(28,67,102,0.17)");
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 1.5, -h / 2 + 1.4, w - 3, h - 2.8, 9);
  ctx.fill();

  for (let i = -1; i <= 1; i += 1) {
    const cx = i * (w * 0.27);
    const bubble = ctx.createRadialGradient(cx - h * 0.05, -h * 0.08, h * 0.03, cx, 0, h * 0.26);
    bubble.addColorStop(0, "rgba(255,255,255,0.95)");
    bubble.addColorStop(0.52, "rgba(220,240,252,0.82)");
    bubble.addColorStop(1, "rgba(132,178,212,0.6)");
    ctx.fillStyle = bubble;
    ctx.beginPath();
    ctx.ellipse(cx, 0, h * 0.19, h * 0.24, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(151, 193, 223, 0.66)";
    ctx.lineWidth = 0.95;
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.42)";
    ctx.beginPath();
    ctx.ellipse(cx - h * 0.06, -h * 0.08, h * 0.08, h * 0.06, -0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawMedicinePack(o, opts) {
  const w = o.size * 2.18;
  const h = o.size * 1.45;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle * 0.95);
  const isSpecial = o.kind === "specialPack" || opts.special;
  const glowPulse = isSpecial ? 0.55 + Math.sin(game.elapsed * 8.2 + o.glowSeed) * 0.45 : 0;
  if (isSpecial) {
    ctx.shadowColor = colorWithAlpha(opts.glow || "#8be8ff", 0.78);
    ctx.shadowBlur = 18 + glowPulse * 16;
    ctx.shadowOffsetY = 0;
  }
  const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  grad.addColorStop(0, "#f8fcff");
  grad.addColorStop(1, "#dceaf6");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, 10);
  ctx.fill();
  ctx.strokeStyle = "rgba(178,198,218,0.9)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = opts.accent || "#2d7fb8";
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 2, -h / 2 + 2, w - 4, h * 0.24, 8);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.94)";
  const brandSize = Math.floor(
    Math.max(7, Math.min(h * 0.17, h * 0.22 - Math.max(0, (opts.brand || "").length - 8) * 0.45))
  );
  ctx.font = `${brandSize}px Trebuchet MS`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(opts.brand, -w * 0.42, -h * 0.38);

  ctx.fillStyle = "rgba(20,45,68,0.92)";
  ctx.font = `${Math.floor(Math.max(10, h * 0.2))}px Trebuchet MS`;
  ctx.fillText(opts.name, -w * 0.42, -h * 0.05);
  ctx.fillStyle = "rgba(59,92,122,0.9)";
  ctx.font = `${Math.floor(Math.max(7, h * 0.135))}px Trebuchet MS`;
  ctx.fillText(opts.dose, -w * 0.42, h * 0.2);

  ctx.fillStyle = "rgba(111, 186, 232, 0.28)";
  ctx.beginPath();
  ctx.arc(w * 0.31, h * 0.08, h * 0.27, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(84, 158, 206, 0.56)";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(w * 0.23, h * 0.08);
  ctx.lineTo(w * 0.39, h * 0.08);
  ctx.moveTo(w * 0.31, h * 0);
  ctx.lineTo(w * 0.31, h * 0.16);
  ctx.stroke();

  if (isSpecial) {
    ctx.strokeStyle = colorWithAlpha(opts.glow || "#8be8ff", 0.92);
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.roundRect(-w / 2 - 2, -h / 2 - 2, w + 4, h + 4, 11);
    ctx.stroke();
  }
  ctx.restore();
}

function drawPackAspirin(o) {
  drawMedicinePack(o, { brand: "Bayer", name: "ASPIRIN", dose: "500 mg", accent: "#2273ad", glow: "#69deff" });
}

function drawPackIbuprofen(o) {
  drawMedicinePack(o, {
    brand: "Johnson & Johnson",
    name: "IBUPROFEN",
    dose: "400 mg",
    accent: "#1b8f76",
    glow: "#63f5d5"
  });
}

function drawPackCetirizin(o) {
  drawMedicinePack(o, { brand: "Biontech", name: "CETIRIZIN", dose: "10 mg", accent: "#8761c2", glow: "#d1b3ff" });
}

function drawPackAntibiotika(o) {
  drawMedicinePack(o, { brand: "Pfizer", name: "ANTIBIOTIKA", dose: "500 mg", accent: "#cb7a3c", glow: "#ffc57d" });
}

function drawPackInsulin(o) {
  drawMedicinePack(o, { brand: "Novo Nordisk", name: "INSULIN", dose: "100 IU/ml", accent: "#2f9ad6", glow: "#9ee4ff" });
}

function drawPackViagra(o) {
  drawMedicinePack(o, { brand: "Pfizer", name: "VIAGRA", dose: "50 mg", accent: "#2f7de4", glow: "#85c1ff" });
}

function drawPackOmega3(o) {
  drawMedicinePack(o, { brand: "Biontech", name: "OMEGA-3", dose: "1000 mg", accent: "#b8743f", glow: "#e0a768" });
}

function drawPackTilidin(o) {
  drawMedicinePack(o, { brand: "ratiopharm", name: "TILIDIN", dose: "100 mg", accent: "#d88f5a", glow: "#ffcda9" });
}

function drawPackPropofol(o) {
  drawMedicinePack(o, { brand: "Fresenius Kabi", name: "PROPOFOL", dose: "20 mg/ml", accent: "#5f9fb1", glow: "#bde8f2" });
}

function drawPackVomex(o) {
  drawMedicinePack(o, { brand: "Klinge Pharma", name: "VOMEX", dose: "50 mg", accent: "#bf66a4", glow: "#ffc3e2" });
}

function drawPackBuscopan(o) {
  drawMedicinePack(o, { brand: "Sanofi", name: "BUSCOPAN", dose: "10 mg", accent: "#4eaf59", glow: "#b6efb8" });
}

function drawPackImupret(o) {
  drawMedicinePack(o, { brand: "Bionorica", name: "IMUPRET", dose: "N", accent: "#af7a41", glow: "#efc891" });
}

function drawVirus(o) {
  const r = o.size;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);
  const coreR = r * 0.74;

  // Soft shadow for depth.
  ctx.fillStyle = "rgba(21, 8, 22, 0.26)";
  ctx.beginPath();
  ctx.ellipse(0, coreR * 0.92, coreR * 0.9, coreR * 0.28, 0, 0, Math.PI * 2);
  ctx.fill();

  // Spikes with subtle highlight and darker underside to feel 3D.
  for (let i = 0; i < 12; i += 1) {
    const a = (i / 12) * Math.PI * 2;
    const sx = Math.cos(a) * coreR;
    const sy = Math.sin(a) * coreR;
    const ex = Math.cos(a) * r * 1.08;
    const ey = Math.sin(a) * r * 1.08;
    const lx = Math.cos(a + 0.14) * coreR * 0.95;
    const ly = Math.sin(a + 0.14) * coreR * 0.95;

    ctx.strokeStyle = "rgba(122, 22, 60, 0.55)";
    ctx.lineWidth = 4.4;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    const spikeGrad = ctx.createLinearGradient(sx, sy, ex, ey);
    spikeGrad.addColorStop(0, "#ff6f9e");
    spikeGrad.addColorStop(1, "#ff9fbc");
    ctx.strokeStyle = spikeGrad;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    const tipGrad = ctx.createRadialGradient(ex - 0.8, ey - 0.8, 0.5, ex, ey, 4.4);
    tipGrad.addColorStop(0, "#ffd0de");
    tipGrad.addColorStop(1, "#ff8db2");
    ctx.fillStyle = tipGrad;
    ctx.beginPath();
    ctx.arc(ex, ey, 3.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(142, 26, 73, 0.55)";
    ctx.lineWidth = 0.9;
    ctx.stroke();
  }

  // Core sphere with stronger volume.
  const body = ctx.createRadialGradient(-coreR * 0.3, -coreR * 0.32, coreR * 0.15, 0, 0, coreR);
  body.addColorStop(0, "#ff9dbc");
  body.addColorStop(0.48, "#f74b7f");
  body.addColorStop(1, "#c31f55");
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(0, 0, coreR, 0, Math.PI * 2);
  ctx.fill();

  // Inner rim.
  const rim = ctx.createLinearGradient(0, -coreR, 0, coreR);
  rim.addColorStop(0, "rgba(255, 193, 214, 0.76)");
  rim.addColorStop(1, "rgba(125, 14, 56, 0.55)");
  ctx.strokeStyle = rim;
  ctx.lineWidth = 2.3;
  ctx.beginPath();
  ctx.arc(0, 0, coreR - 0.6, 0, Math.PI * 2);
  ctx.stroke();

  // Specular highlights.
  ctx.fillStyle = "rgba(255,255,255,0.48)";
  ctx.beginPath();
  ctx.ellipse(-coreR * 0.22, -coreR * 0.28, coreR * 0.28, coreR * 0.18, -0.36, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.22)";
  ctx.beginPath();
  ctx.ellipse(coreR * 0.18, -coreR * 0.08, coreR * 0.16, coreR * 0.1, 0.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawSyringe(o) {
  const w = o.size * 2.5;
  const h = o.size * 0.78;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);

  ctx.fillStyle = "rgba(18, 34, 55, 0.32)";
  ctx.beginPath();
  ctx.ellipse(-w * 0.08, h * 0.55, w * 0.45, h * 0.22, 0, 0, Math.PI * 2);
  ctx.fill();

  const barrel = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  barrel.addColorStop(0, "rgba(245, 252, 255, 0.98)");
  barrel.addColorStop(0.6, "rgba(219, 238, 250, 0.94)");
  barrel.addColorStop(1, "rgba(170, 207, 233, 0.94)");
  ctx.fillStyle = barrel;
  ctx.beginPath();
  ctx.roundRect(-w * 0.3, -h * 0.38, w * 0.5, h * 0.76, h * 0.22);
  ctx.fill();
  ctx.strokeStyle = "rgba(136, 178, 207, 0.92)";
  ctx.lineWidth = 1.7;
  ctx.stroke();
  ctx.strokeStyle = "rgba(255,255,255,0.48)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(-w * 0.292, -h * 0.33, w * 0.484, h * 0.2, h * 0.1);
  ctx.stroke();

  const toxinGrad = ctx.createLinearGradient(-w * 0.26, 0, w * 0.08, 0);
  toxinGrad.addColorStop(0, "rgba(170, 255, 74, 0.78)");
  toxinGrad.addColorStop(1, "rgba(89, 228, 54, 0.82)");
  ctx.fillStyle = toxinGrad;
  ctx.fillRect(-w * 0.26, -h * 0.25, w * 0.34, h * 0.5);
  ctx.fillStyle = "rgba(224, 255, 177, 0.68)";
  ctx.fillRect(-w * 0.25, -h * 0.2, w * 0.18, h * 0.08);
  ctx.fillStyle = "rgba(86, 220, 42, 0.26)";
  ctx.fillRect(-w * 0.24, h * 0.04, w * 0.3, h * 0.12);

  const handleGrad = ctx.createLinearGradient(-w * 0.44, 0, -w * 0.24, 0);
  handleGrad.addColorStop(0, "#b3d8ef");
  handleGrad.addColorStop(1, "#79afd3");
  ctx.fillStyle = handleGrad;
  ctx.fillRect(-w * 0.44, -h * 0.1, w * 0.14, h * 0.2);
  ctx.fillRect(-w * 0.33, -h * 0.26, w * 0.05, h * 0.52);

  const neckGrad = ctx.createLinearGradient(w * 0.2, 0, w * 0.36, 0);
  neckGrad.addColorStop(0, "#9ecae8");
  neckGrad.addColorStop(1, "#5a9ecf");
  ctx.fillStyle = neckGrad;
  ctx.beginPath();
  ctx.roundRect(w * 0.2, -h * 0.22, w * 0.16, h * 0.44, h * 0.16);
  ctx.fill();

  ctx.strokeStyle = "#c8e5f9";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(w * 0.36, 0);
  ctx.lineTo(w * 0.56, 0);
  ctx.stroke();
  ctx.strokeStyle = "#d3f1ff";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(w * 0.56, 0);
  ctx.lineTo(w * 0.65, -h * 0.1);
  ctx.stroke();

  ctx.fillStyle = "rgba(255,255,255,0.58)";
  ctx.beginPath();
  ctx.roundRect(-w * 0.24, -h * 0.3, w * 0.22, h * 0.11, h * 0.04);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.ellipse(-w * 0.08, -h * 0.14, w * 0.16, h * 0.1, -0.18, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawInsulinSyringe(o) {
  const w = o.size * 2.1;
  const h = o.size * 0.64;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.angle);

  ctx.fillStyle = "rgba(20, 39, 61, 0.3)";
  ctx.beginPath();
  ctx.ellipse(-w * 0.04, h * 0.52, w * 0.38, h * 0.2, 0, 0, Math.PI * 2);
  ctx.fill();

  const barrel = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  barrel.addColorStop(0, "rgba(244, 252, 255, 0.98)");
  barrel.addColorStop(0.58, "rgba(223, 241, 252, 0.95)");
  barrel.addColorStop(1, "rgba(178, 211, 235, 0.95)");
  ctx.fillStyle = barrel;
  ctx.beginPath();
  ctx.roundRect(-w * 0.26, -h * 0.35, w * 0.47, h * 0.7, h * 0.2);
  ctx.fill();
  ctx.strokeStyle = "rgba(149, 188, 212, 0.92)";
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.strokeStyle = "rgba(255,255,255,0.48)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(-w * 0.252, -h * 0.3, w * 0.456, h * 0.18, h * 0.08);
  ctx.stroke();

  const insulin = ctx.createLinearGradient(-w * 0.22, 0, w * 0.08, 0);
  insulin.addColorStop(0, "rgba(123, 216, 255, 0.7)");
  insulin.addColorStop(1, "rgba(83, 194, 242, 0.76)");
  ctx.fillStyle = insulin;
  ctx.fillRect(-w * 0.22, -h * 0.2, w * 0.28, h * 0.4);
  ctx.fillStyle = "rgba(223, 247, 255, 0.66)";
  ctx.fillRect(-w * 0.2, -h * 0.16, w * 0.14, h * 0.07);

  const handleGrad = ctx.createLinearGradient(-w * 0.39, 0, -w * 0.23, 0);
  handleGrad.addColorStop(0, "#b6d8ee");
  handleGrad.addColorStop(1, "#7eafd2");
  ctx.fillStyle = handleGrad;
  ctx.fillRect(-w * 0.39, -h * 0.09, w * 0.12, h * 0.18);
  ctx.fillRect(-w * 0.3, -h * 0.22, w * 0.045, h * 0.44);

  const neckGrad = ctx.createLinearGradient(w * 0.2, 0, w * 0.32, 0);
  neckGrad.addColorStop(0, "#98c3e0");
  neckGrad.addColorStop(1, "#629fca");
  ctx.fillStyle = neckGrad;
  ctx.beginPath();
  ctx.roundRect(w * 0.2, -h * 0.18, w * 0.12, h * 0.36, h * 0.12);
  ctx.fill();

  ctx.strokeStyle = "#cae8fb";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(w * 0.32, 0);
  ctx.lineTo(w * 0.52, 0);
  ctx.stroke();
  ctx.strokeStyle = "#d9f3ff";
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.moveTo(w * 0.52, 0);
  ctx.lineTo(w * 0.6, -h * 0.08);
  ctx.stroke();

  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.beginPath();
  ctx.ellipse(-w * 0.06, -h * 0.13, w * 0.14, h * 0.1, -0.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawBoss(o) {
  const { w: dw, h: dh } = getBossRenderSize(o);
  const r = Math.max(dw, dh) * 0.5;
  const shakeRatio = Math.max(0, o.bossShakeTime || 0) / 0.16;
  const shakeAmp = (o.bossShakeAmp || 0) * shakeRatio;
  const sx = Math.sin(game.elapsed * 78 + o.bossMoveSeed) * shakeAmp;
  const sy = Math.cos(game.elapsed * 95 + o.bossMoveSeed * 1.7) * shakeAmp;
  ctx.save();
  ctx.translate(o.x + sx, o.y + sy);

  const glow = ctx.createRadialGradient(0, 0, r * 0.25, 0, 0, r * 1.45);
  glow.addColorStop(0, "rgba(255, 245, 190, 0.35)");
  glow.addColorStop(1, "rgba(255, 245, 190, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.45, 0, Math.PI * 2);
  ctx.fill();

  const portraitRec = ensureBossImageRecord(o?.portraitSrc || LEGACY_BOSS_IMAGE_CANDIDATES[0]);
  if (portraitRec?.ready) {
    ctx.save();
    ctx.shadowColor = "rgba(5, 18, 33, 0.62)";
    ctx.shadowBlur = 30;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.drawImage(portraitRec.img, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  } else {
    const grad = ctx.createLinearGradient(-dw / 2, -dh / 2, dw / 2, dh / 2);
    grad.addColorStop(0, "#ffe9d5");
    grad.addColorStop(1, "#ffc7aa");
    ctx.save();
    ctx.shadowColor = "rgba(5, 18, 33, 0.62)";
    ctx.shadowBlur = 30;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(-dw / 2, -dh / 2, dw, dh, Math.min(20, dh * 0.2));
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = "rgba(20,40,64,0.65)";
    ctx.font = `${Math.floor(Math.max(18, dh * 0.34))}px Trebuchet MS`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("BOSS", 0, 2);
  }

  const hpRatio = Math.max(0, o.bossHp / o.bossMaxHp);
  const lifeRemainRaw = Number.isFinite(o.bossExpireAt) ? o.bossExpireAt - game.elapsed : -1;
  const lifeRemain = Math.max(0, lifeRemainRaw);
  const barW = Math.max(80, dw * 0.78);
  const barH = 10;
  const barX = -barW / 2;
  const barY = -dh / 2 - 20;
  ctx.fillStyle = "rgba(27, 41, 56, 0.8)";
  ctx.beginPath();
  ctx.roundRect(barX, barY, barW, barH, 999);
  ctx.fill();
  ctx.fillStyle = "rgba(255, 230, 130, 0.95)";
  ctx.beginPath();
  ctx.roundRect(barX, barY, barW * hpRatio, barH, 999);
  ctx.fill();

  if (lifeRemain > 0 && Number.isFinite(lifeRemainRaw) && lifeRemainRaw < 120) {
    ctx.fillStyle = "rgba(255, 244, 188, 0.95)";
    ctx.font = `${Math.floor(Math.max(16, dh * 0.19))}px Trebuchet MS`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const sec = Math.max(0, Math.ceil(lifeRemain));
    ctx.fillText(`${sec}s`, 0, barY - 14);
  }
  ctx.restore();
}

function drawUnifiedShadow(o) {
  if (o.type === "boss") return;
  const hasReadyAssetSprite = Boolean(assetSystem.getImageRecordByType(o.type)?.ready);
  if (hasReadyAssetSprite && (o.kind === "pill" || o.type === "syringe" || o.kind === "virus" || o.type === "virus")) {
    // Asset pills/syringe/virus render sprite-shaped shadows in AssetSystem.
    return;
  }

  let rx = o.size * 0.58;
  let ry = o.size * 0.2;
  let yOffset = o.size * 0.58;
  let alpha = 0.34;

  if (o.type !== "boss") {
    const assetShadow = assetSystem.getShadowSpec(o);
    if (assetShadow) {
      rx = assetShadow.rx;
      ry = assetShadow.ry;
      yOffset = assetShadow.yOffset;
      alpha = assetShadow.alpha;
    } else if (o.type === "blisterStrip" || o.type === "blister") {
      rx = o.size * 0.86;
      ry = o.size * 0.24;
      yOffset = o.size * 0.62;
    } else if (o.type.startsWith("pack")) {
      rx = o.size * 0.78;
      ry = o.size * 0.24;
      yOffset = o.size * 0.66;
    } else if (o.type === "syringe" || o.type === "insulinSyringe") {
      rx = o.size * 0.88;
      ry = o.size * 0.2;
      yOffset = o.size * 0.54;
    } else if (o.kind === "virus") {
      rx = o.size * 0.62;
      ry = o.size * 0.22;
      yOffset = o.size * 0.64;
    }
  }

  ctx.save();
  ctx.translate(o.x, o.y + yOffset);
  ctx.rotate(o.angle * 0.05);
  ctx.fillStyle = `rgba(8, 20, 33, ${alpha})`;
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawObject(o) {
  drawUnifiedShadow(o);
  const renderedByAsset = assetSystem.drawObject(ctx, o);
  if (renderedByAsset) return;
  if (o.kind === "pill" && o.type !== "globuliOrb") return;
  if (o.type === "capsule") drawCapsule(o);
  else if (o.type === "capsuleSun") drawColorCapsule(o, "#ffd34d", "#ff9f36");
  else if (o.type === "capsuleBerry") drawColorCapsule(o, "#ff6d95", "#8d7bff");
  else if (o.type === "capsuleMint") drawColorCapsule(o, "#62e3a9", "#57c4ff");
  else if (o.type === "capsuleTilidin") drawColorCapsule(o, "#ffd7ac", "#ff9d66");
  else if (o.type === "capsulePropofol") drawColorCapsule(o, "#f3fcff", "#88c8d6");
  else if (o.type === "tablet") drawTablet(o);
  else if (o.type === "tabletAspirin") drawColorTablet(o, "#f5f8ff", "rgba(142, 165, 205, 0.76)");
  else if (o.type === "tabletPink") drawColorTablet(o, "#ff95bb", "rgba(214,112,156,0.72)");
  else if (o.type === "tabletLime") drawColorTablet(o, "#d7ff7f", "rgba(145,190,86,0.7)");
  else if (o.type === "tabletCetirizinMini") drawColorTablet(o, "#d8ecff", "rgba(119, 156, 198, 0.75)");
  else if (o.type === "tabletCetirizinGlobuli") drawColorTablet(o, "#d8ecff", "rgba(119, 156, 198, 0.75)");
  else if (o.type === "globuliOrb") drawGlobuliOrb(o);
  else if (o.type === "tabletVomex") drawColorTablet(o, "#ffc8e5", "rgba(184,102,152,0.72)");
  else if (o.type === "tabletBuscopan") drawColorTablet(o, "#ccf1bc", "rgba(104,160,92,0.72)");
  else if (o.type === "viagraBlue") drawViagraBlue(o);
  else if (o.type === "softgel") drawSoftgel(o);
  else if (o.type === "softgelOmega") drawOmegaSoftgel(o);
  else if (o.type === "softgelImupret") drawColorCapsule(o, "#d2a06f", "#8d5d35");
  else if (o.type === "insulinSyringe") drawInsulinSyringe(o);
  else if (o.type === "caplet") drawCaplet(o);
  else if (o.type === "capletIbuprofen") drawIbuprofenCaplet(o);
  else if (o.type === "blisterStrip") drawBlisterStrip(o);
  else if (o.type === "packAspirin") drawPackAspirin(o);
  else if (o.type === "packIbuprofen") drawPackIbuprofen(o);
  else if (o.type === "packCetirizin") drawPackCetirizin(o);
  else if (o.type === "packAntibiotika") drawPackAntibiotika(o);
  else if (o.type === "packInsulin") drawPackInsulin(o);
  else if (o.type === "packViagra") drawPackViagra(o);
  else if (o.type === "packOmega3") drawPackOmega3(o);
  else if (o.type === "packTilidin") drawPackTilidin(o);
  else if (o.type === "packPropofol") drawPackPropofol(o);
  else if (o.type === "packVomex") drawPackVomex(o);
  else if (o.type === "packBuscopan") drawPackBuscopan(o);
  else if (o.type === "packImupret") drawPackImupret(o);
  else if (o.type === "packGlobuli") drawPackCetirizin(o);
  else if (o.type === "blister") drawBlister(o);
  else if (o.type === "boss") drawBoss(o);
  else if (o.type === "syringe") drawSyringe(o);
  else if (o.kind === "pill" || o.kind === "specialPack") drawCapsule(o);
  else drawVirus(o);
}

function drawTrail() {
  if (game.trails.length < 2) return;
  const points = game.trails;
  const filtered = [points[0]];
  for (let i = 1; i < points.length - 1; i += 1) {
    const p0 = points[i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    filtered.push({
      x: p1.x * 0.58 + (p0.x + p2.x) * 0.21,
      y: p1.y * 0.58 + (p0.y + p2.y) * 0.21,
      t: p1.t,
    });
  }
  filtered.push(points[points.length - 1]);

  const first = filtered[0];
  const last = filtered[filtered.length - 1];
  const segCount = filtered.length - 1;
  const tipPulse = 0.72 + Math.sin(game.elapsed * 16) * 0.28;
  let avgLen = 0;

  const createSmoothPath = (offset = 0) => {
    const path = new Path2D();
    if (filtered.length < 2) return path;
    path.moveTo(filtered[0].x, filtered[0].y);
    for (let i = 1; i < filtered.length; i += 1) {
      const prev = filtered[i - 1];
      const cur = filtered[i];
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      const segLen = Math.max(1, Math.hypot(dx, dy));
      avgLen += segLen;
      const nx = -dy / segLen;
      const ny = dx / segLen;
      const ox = nx * offset;
      const oy = ny * offset;
      const mx = (prev.x + cur.x) * 0.5 + ox;
      const my = (prev.y + cur.y) * 0.5 + oy;
      path.quadraticCurveTo(prev.x + ox, prev.y + oy, mx, my);
      if (i === filtered.length - 1) {
        path.quadraticCurveTo(cur.x + ox, cur.y + oy, cur.x + ox, cur.y + oy);
      }
    }
    return path;
  };

  const avgSpeed = avgLen / segCount;
  const bladeWidth = clamp(13 + avgSpeed * 0.045, 14, 26);
  const edgeOffset = bladeWidth * 0.24;

  const centerPath = createSmoothPath(0);
  const edgePathA = createSmoothPath(edgeOffset);
  const edgePathB = createSmoothPath(-edgeOffset);

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const glowGrad = ctx.createLinearGradient(first.x, first.y, last.x, last.y);
  glowGrad.addColorStop(0, "rgba(255, 122, 42, 0.36)");
  glowGrad.addColorStop(0.55, "rgba(255, 88, 38, 0.48)");
  glowGrad.addColorStop(1, "rgba(255, 198, 72, 0.56)");

  ctx.shadowColor = "rgba(255, 170, 68, 0.5)";
  ctx.shadowBlur = 16;
  ctx.strokeStyle = glowGrad;
  ctx.lineWidth = bladeWidth + 12;
  ctx.stroke(centerPath);

  const bladeGrad = ctx.createLinearGradient(first.x, first.y, last.x, last.y);
  bladeGrad.addColorStop(0, "rgba(255, 118, 42, 0.97)");
  bladeGrad.addColorStop(0.5, "rgba(255, 82, 44, 0.99)");
  bladeGrad.addColorStop(1, "rgba(255, 196, 70, 0.99)");
  ctx.shadowBlur = 8;
  ctx.shadowColor = "rgba(255, 122, 52, 0.44)";
  ctx.strokeStyle = bladeGrad;
  ctx.lineWidth = bladeWidth;
  ctx.stroke(centerPath);

  const coreGrad = ctx.createLinearGradient(first.x, first.y, last.x, last.y);
  coreGrad.addColorStop(0, "rgba(255, 242, 164, 0.96)");
  coreGrad.addColorStop(1, "rgba(255, 214, 104, 0.98)");
  ctx.shadowBlur = 0;
  ctx.strokeStyle = coreGrad;
  ctx.lineWidth = Math.max(2.8, bladeWidth * 0.24);
  ctx.stroke(centerPath);

  ctx.strokeStyle = "rgba(255, 225, 136, 0.82)";
  ctx.lineWidth = Math.max(1.1, bladeWidth * 0.09);
  ctx.stroke(edgePathA);
  ctx.stroke(edgePathB);

  const tipR = Math.max(4.2, bladeWidth * 0.34) * tipPulse;
  const tipGlow = ctx.createRadialGradient(last.x, last.y, 0, last.x, last.y, tipR * 3.2);
  tipGlow.addColorStop(0, "rgba(255, 246, 182, 0.95)");
  tipGlow.addColorStop(0.4, "rgba(255, 176, 86, 0.7)");
  tipGlow.addColorStop(1, "rgba(255, 120, 68, 0)");
  ctx.fillStyle = tipGlow;
  ctx.beginPath();
  ctx.arc(last.x, last.y, tipR * 3.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawFrenzyBanner() {
  if (!game.frenzyActive) return;
  const profile = getFrenzyProfile();
  const remain = Math.max(0, game.frenzyEndAt - game.elapsed);
  const pulse = 0.6 + Math.sin(game.elapsed * 11) * 0.4;
  const w = Math.min(game.width * 0.74, 360);
  const h = 46;
  const x = (game.width - w) / 2;
  const y = Math.max(78, game.height * 0.12);

  ctx.save();
  ctx.shadowColor = colorWithAlpha(profile.glow, 0.65);
  ctx.shadowBlur = 16 + pulse * 10;
  ctx.fillStyle = "rgba(11, 28, 46, 0.82)";
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 999);
  ctx.fill();
  ctx.strokeStyle = colorWithAlpha(profile.glow, 0.88);
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.shadowBlur = 0;

  ctx.fillStyle = "rgba(235, 248, 255, 0.96)";
  ctx.font = `${Math.max(15, Math.floor(h * 0.38))}px Trebuchet MS`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`${profile.label} • ${remain.toFixed(1)}s`, x + w / 2, y + h / 2);
  ctx.restore();
}

function drawBossRewardBanner() {
  if (game.bossRewardTimer <= 0) return;
  const t = game.bossRewardTimer;
  const alpha = Math.min(1, t / 1.2);
  const pulse = 0.58 + Math.sin(game.elapsed * 18) * 0.42;
  const w = Math.min(game.width * 0.8, 430);
  const h = 56;
  const x = (game.width - w) / 2;
  const y = Math.max(110, game.height * 0.17);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.shadowColor = "rgba(255, 211, 118, 0.75)";
  ctx.shadowBlur = 18 + pulse * 10;
  const bg = ctx.createLinearGradient(x, y, x + w, y + h);
  bg.addColorStop(0, "rgba(82, 39, 12, 0.9)");
  bg.addColorStop(1, "rgba(138, 63, 20, 0.9)");
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 999);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 231, 166, 0.96)";
  ctx.lineWidth = 2.2;
  ctx.stroke();
  ctx.shadowBlur = 0;

  ctx.fillStyle = "rgba(255, 247, 213, 0.98)";
  ctx.font = `${Math.max(17, Math.floor(h * 0.39))}px Trebuchet MS`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`BOSS BESIEGT +${game.bossRewardPoints}`, x + w / 2, y + h / 2);
  ctx.restore();
}

function drawBossArrivalBanner() {
  if (game.bossArrivalTimer <= 0 || !game.bossArrivalText) return;
  const t = game.bossArrivalTimer;
  const alpha = Math.min(1, t / 0.35);
  const pulse = 0.5 + Math.sin(game.elapsed * 16) * 0.5;
  const w = Math.min(game.width * 0.74, 390);
  const h = 50;
  const x = (game.width - w) / 2;
  const y = game.height * 0.5 - h * 0.5;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.shadowColor = "rgba(255, 205, 112, 0.72)";
  ctx.shadowBlur = 14 + pulse * 8;
  const bg = ctx.createLinearGradient(x, y, x + w, y + h);
  bg.addColorStop(0, "rgba(70, 36, 10, 0.88)");
  bg.addColorStop(1, "rgba(112, 61, 20, 0.9)");
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 999);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 233, 170, 0.95)";
  ctx.lineWidth = 2.1;
  ctx.stroke();
  ctx.shadowBlur = 0;

  ctx.fillStyle = "rgba(255, 247, 213, 0.99)";
  ctx.font = `${Math.max(15, Math.floor(h * 0.36))}px Trebuchet MS`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(game.bossArrivalText, x + w / 2, y + h / 2);
  ctx.restore();
}

function drawBossRapidBanner() {
  if (game.bossRapidTimer <= 0 || !game.bossRapidText) return;
  const t = game.bossRapidTimer;
  const alpha = Math.min(1, t / 0.24);
  const pulse = 0.52 + Math.sin(game.elapsed * 20) * 0.48;
  const w = Math.min(game.width * 0.74, 400);
  const h = 46;
  const x = (game.width - w) / 2;
  const y = game.height * 0.56 - h * 0.5;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.shadowColor = "rgba(255, 200, 90, 0.68)";
  ctx.shadowBlur = 11 + pulse * 8;
  const bg = ctx.createLinearGradient(x, y, x + w, y + h);
  bg.addColorStop(0, "rgba(80, 45, 12, 0.76)");
  bg.addColorStop(1, "rgba(126, 72, 22, 0.8)");
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 999);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 232, 168, 0.9)";
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.shadowBlur = 0;

  ctx.fillStyle = "rgba(255, 248, 223, 0.98)";
  ctx.font = `${Math.max(15, Math.floor(h * 0.36))}px Trebuchet MS`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(game.bossRapidText, x + w / 2, y + h / 2);
  ctx.restore();
}

function drawSpecialRewardBanner() {
  if (game.specialRewardTimer <= 0) return;
  const t = game.specialRewardTimer;
  const alpha = Math.min(1, t / 1.3);
  const pulse = 0.58 + Math.sin(game.elapsed * 16) * 0.42;
  const w = Math.min(game.width * 0.8, 430);
  const h = 54;
  const x = (game.width - w) / 2;
  const y = Math.max(150, game.height * 0.23);
  const glow = game.specialRewardGlow || "#ffe39c";

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.shadowColor = colorWithAlpha(glow, 0.82);
  ctx.shadowBlur = 16 + pulse * 12;
  const bg = ctx.createLinearGradient(x, y, x + w, y + h);
  bg.addColorStop(0, "rgba(58, 36, 11, 0.93)");
  bg.addColorStop(1, "rgba(112, 66, 16, 0.92)");
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 999);
  ctx.fill();
  ctx.strokeStyle = colorWithAlpha(glow, 0.96);
  ctx.lineWidth = 2.2;
  ctx.stroke();
  ctx.shadowBlur = 0;

  ctx.fillStyle = "rgba(255, 247, 214, 0.99)";
  ctx.font = `${Math.max(15, Math.floor(h * 0.35))}px Trebuchet MS`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`${game.specialRewardLabel} +${game.specialRewardPoints}`, x + w / 2, y + h / 2);
  ctx.restore();
}

function drawParalysisOverlay() {
  if (game.paralysisTimer <= 0) return;
  const t = Math.max(0, game.paralysisTimer);
  const alpha = Math.min(0.34, 0.12 + t * 0.08);
  const pulse = 0.6 + Math.sin(game.elapsed * 18) * 0.4;

  ctx.save();
  const grad = ctx.createRadialGradient(game.width * 0.5, game.height * 0.5, 8, game.width * 0.5, game.height * 0.5, game.width * 0.82);
  grad.addColorStop(0, `rgba(145, 195, 255, ${alpha * 0.35})`);
  grad.addColorStop(1, `rgba(90, 152, 234, ${alpha})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, game.width, game.height);

  const w = Math.min(300, game.width * 0.7);
  const h = 44;
  const x = game.width * 0.5 - w / 2;
  const y = Math.max(86, game.height * 0.15);
  ctx.shadowColor = "rgba(128, 189, 255, 0.7)";
  ctx.shadowBlur = 14 + pulse * 6;
  ctx.fillStyle = "rgba(14, 40, 71, 0.86)";
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 999);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "rgba(165, 214, 255, 0.95)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "rgba(233, 247, 255, 0.98)";
  ctx.font = `${Math.max(14, Math.floor(h * 0.4))}px Trebuchet MS`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`GELÄHMT ${t.toFixed(1)}s`, x + w / 2, y + h / 2);
  ctx.restore();
}

function cutCheck() {
  if (!pointer.active || !pointer.moved) return;
  if (game.paralysisTimer > 0) {
    pointer.moved = false;
    return;
  }

  const x1 = pointer.lastX;
  const y1 = pointer.lastY;
  const x2 = pointer.x;
  const y2 = pointer.y;
  const slashDx = x2 - x1;
  const slashDy = y2 - y1;
  const slashLen = Math.max(1, Math.hypot(slashDx, slashDy));
  if (slashLen < 7) {
    pointer.moved = false;
    return;
  }

  const now = performance.now();
  if (pointer.lastMoveAt > 0 && now - pointer.lastMoveAt > 230) {
    resetSwipeComboTracking();
  }
  pointer.lastMoveAt = now;

  const swipeMag = Math.hypot(pointer.swipeXSum, pointer.swipeYSum);
  if (swipeMag > 10) {
    const dirDot = (pointer.swipeXSum * slashDx + pointer.swipeYSum * slashDy) / (swipeMag * slashLen);
    // Treat strong reversals as a new swing, so combos only come from one natural stroke.
    if (dirDot < 0.2) {
      resetSwipeComboTracking();
    }
  }
  pointer.swipeXSum = pointer.swipeXSum * 0.72 + slashDx;
  pointer.swipeYSum = pointer.swipeYSum * 0.72 + slashDy;

  const segMinX = Math.min(x1, x2);
  const segMaxX = Math.max(x1, x2);
  const segMinY = Math.min(y1, y2);
  const segMaxY = Math.max(y1, y2);

  let cutThisFrame = 0;
  let pillCutsThisSlash = 0;
  let pillCutXSum = 0;
  let pillCutYSum = 0;

  for (let idx = 0; idx < game.objects.length; idx += 1) {
    const o = game.objects[idx];
    if (o.sliced || o.hitCooldown > 0) continue;

    if (o.kind === "boss") {
      const { w, h } = getBossRenderSize(o);
      const sx = 1 / Math.max(12, w * 0.46);
      const sy = 1 / Math.max(12, h * 0.46);
      const distSq = pointToSegmentDistanceSq(o.x * sx, o.y * sy, x1 * sx, y1 * sy, x2 * sx, y2 * sy);
      if (distSq > 1) continue;
    } else {
      const hitRadius = o.size * 0.85;
      const effectiveHitRadius = o.type === "globuliOrb" ? hitRadius * 1.55 : hitRadius;
      if (o.x + effectiveHitRadius < segMinX || o.x - effectiveHitRadius > segMaxX || o.y + effectiveHitRadius < segMinY || o.y - effectiveHitRadius > segMaxY) {
        continue;
      }
      const distSq = pointToSegmentDistanceSq(o.x, o.y, x1, y1, x2, y2);
      if (distSq > effectiveHitRadius * effectiveHitRadius) continue;
    }

    cutThisFrame += 1;

    if (o.kind === "boss") {
      const bossLabel = getBossNameForUi(o);
      o.hitCooldown = 0.07;
      const damage = o.bossVoiceFinished ? BOSS_DAMAGE_AFTER_VOICE : BOSS_DAMAGE_DURING_VOICE;
      if (!o.bossVoiceFinished) {
        const protectedHp = Math.max(1, Math.ceil(o.bossMaxHp * BOSS_VOICE_HP_PROTECT_RATIO));
        o.bossHp = Math.max(protectedHp, o.bossHp - damage);
      } else {
        o.bossHp -= damage;
      }
      const impulse = 11;
      o.vx += (slashDx / slashLen) * impulse;
      o.vy += (slashDy / slashLen) * impulse * 0.45 - 2;
      o.bossShakeTime = 0.14;
      const shakeBase = 1.9;
      const shakeScale = 0.014;
      const shakeMax = 4.8;
      o.bossShakeAmp = Math.min(shakeMax, shakeBase + slashLen * shakeScale);
      const hitPoints = Math.round(BOSS_HIT_BASE_POINTS * game.combo);
      const scoreLabel = bossLabel;
      addScore(hitPoints, { label: scoreLabel });
      game.lastCutAt = performance.now();
      const progress = 1 - o.bossHp / o.bossMaxHp;
      audio.playBossHit(Math.max(0, progress));
      createBurst(o.x + rand(-o.size * 0.25, o.size * 0.25), o.y + rand(-o.size * 0.25, o.size * 0.25), "#ffe18c", 12, 1.2);
      if (o.bossHp <= 0) {
        o.sliced = true;
        audio.stopBossVoice();
        const bossBonus = 1000;
        addScore(bossBonus, { label: `${bossLabel} Bonus` });
        game.bossRewardPoints = bossBonus;
        game.bossRewardTimer = 1.6;
        game.combo = Math.min(12, game.combo + 2);
        triggerBossDefeatFx(o.x, o.y);
        audio.playBossDefeat();
        audio.setHighlightMusic(game.frenzyActive);
      }
    } else if (o.kind === "virus") {
      o.sliced = true;
      createBurst(o.x, o.y, "#ff4d7d", 28, 1.5);
      game.virusFlashTimer = Math.max(game.virusFlashTimer, 0.3);
      game.virusFlashPower = Math.max(game.virusFlashPower, 1.45);
      game.shakeTimer = Math.max(game.shakeTimer, 0.32);
      game.shakePower = Math.max(game.shakePower, 13);
      vibrateIfSupported(70);
      audio.playExplosion();
      audio.playCough();
      const died = loseLife(1);
      game.combo = 1;
      if (died) break;
    } else if (o.kind === "syringe") {
      o.sliced = true;
      createBurst(o.x, o.y, "#8fd0ff", 24, 1.4);
      createBurst(o.x, o.y, "#d7f0ff", 16, 1.1);
      game.virusFlashTimer = Math.max(game.virusFlashTimer, 0.34);
      game.virusFlashPower = Math.max(game.virusFlashPower, 1.35);
      game.shakeTimer = Math.max(game.shakeTimer, 0.34);
      game.shakePower = Math.max(game.shakePower, 14);
      game.paralysisTimer = Math.max(game.paralysisTimer, 2);
      vibrateIfSupported([38, 28, 38]);
      audio.playExplosion();
      audio.playGlassShatter();
      const died = loseLife(1);
      game.combo = 1;
      if (died) break;
    } else if (o.kind === "specialPack") {
      o.sliced = true;
      game.pillsSliced += 1;
      spawnSlicedFragments(o, x1, y1, x2, y2);
      audio.playSlice(1 + game.combo * 0.08);
      audio.playSpecialHit();
      triggerSpecialPackHitFx(o.x, o.y, o.type);
      const bonusReward = getBonusSpecialPackReward(o.type);
      if (bonusReward) {
        if (o.type === "packGlass") {
          addScore(bonusReward.points, { label: "Glass" });
          const burstCount = spawnGlassBurstPills(o.x, o.y, randInt(GLASS_BURST_MIN, GLASS_BURST_MAX));
          if (burstCount > 0) {
            game.pillsSliced += burstCount;
            createBurst(o.x, o.y, "#b5e9ff", 26, 1.85);
          }
        } else {
          addScore(bonusReward.points, { label: bonusReward.label });
          game.specialRewardPoints = bonusReward.points;
          game.specialRewardLabel = bonusReward.label;
          game.specialRewardGlow = bonusReward.glow;
          game.specialRewardTimer = 1.8;
        }
      } else {
        activateFrenzy(o.type);
        addScore(40 * game.combo, { label: getMedicationName(o.type) });
      }
      game.combo = Math.min(12, game.combo + 1);
      game.lastCutAt = performance.now();
      if (o.type === "packGlass" || o.type === "packGlobuli") {
        audio.playGlassShatter();
      }
    } else {
      o.sliced = true;
      pillCutsThisSlash += 1;
      pillCutXSum += o.x;
      pillCutYSum += o.y;
      game.pillsSliced += 1;
      if (o.type !== "globuliOrb") {
        spawnSlicedFragments(o, x1, y1, x2, y2);
      }
      triggerPillHitFeedback(o.x, o.y, o.size);
      game.shakeTimer = Math.max(game.shakeTimer, PILL_HIT_SHAKE_TIME);
      game.shakePower = Math.min(2.4, Math.max(game.shakePower, PILL_HIT_SHAKE_POWER));
      createBurst(o.x, o.y, "#a9ecff", 14, 1.1);
      const basePoints = o.type === "globuliOrb" ? 8 : 10;
      addScore(basePoints * game.combo, { label: getMedicationName(o.type) });
      game.lastCutAt = performance.now();
      if (o.type === "insulinSyringe") {
        audio.playGlassShatter();
      } else {
        audio.playSlice(1 + game.combo * 0.08);
      }
    }
  }

  if (!game.running) {
    pointer.moved = false;
    return;
  }

  if (canRecutNow()) {
    const cutTs = performance.now();
    let recutCount = 0;
    const allowRecut = game.fragments.length < MAX_FRAGMENTS * 0.92;
    const recutPerSlashCap = game.fragments.length > 80 ? 1 : MAX_RECUTS_PER_SLASH;
    for (let i = game.fragments.length - 1; i >= 0; i -= 1) {
      if (!allowRecut) break;
      if (recutCount >= recutPerSlashCap) break;
      const f = game.fragments[i];
      if (f.fragmentClass !== "main") continue;
      if ((f.cutLevel || 0) >= MAX_FRAGMENT_RECUT_LEVEL) continue;
      if (f.life <= 0 || f.size < 10) continue;
      if ((f.recutLockUntil || 0) > cutTs) continue;

      const hitRadius = f.size * 0.56;
      if (f.x + hitRadius < segMinX || f.x - hitRadius > segMaxX || f.y + hitRadius < segMinY || f.y - hitRadius > segMaxY) continue;
      const distSq = pointToSegmentDistanceSq(f.x, f.y, x1, y1, x2, y2);
      if (distSq > hitRadius * hitRadius) continue;

      cutThisFrame += 1;
      recutCount += 1;
      game.fragments.splice(i, 1);
      recutFragment(f, x1, y1, x2, y2);
      createBurst(f.x, f.y, "#d7f5ff", 6, 0.82);
      game.lastCutAt = performance.now();
      audio.playSlice(0.72 + game.combo * 0.04);
    }
  }

  if (cutThisFrame > 0) {
    if (pillCutsThisSlash > 0) {
      pointer.swipePillCuts += pillCutsThisSlash;
      const comboTier = Math.min(8, pointer.swipePillCuts);
      while (pointer.swipeComboMilestone < comboTier) {
        pointer.swipeComboMilestone += 1;
        if (pointer.swipeComboMilestone < 2) continue;
        showComboPopup(pointer.swipeComboMilestone);
        game.combo = Math.min(12, game.combo + 1);
        audio.playCombo(game.combo);
      }
    } else {
      const diff = performance.now() - game.lastCutAt;
      if (diff > 850) game.combo = 1;
    }
  }

  pointer.moved = false;
}

function loseLife(amount = 1) {
  if (game.lives <= 0) return true;
  game.lives = Math.max(0, game.lives - amount);
  audio.playMiss();
  syncHud();
  if (game.lives <= 0) {
    finishGame({ playGameOverSfx: false });
    window.setTimeout(() => {
      audio.playGameOver();
    }, 20);
    return true;
  }
  return false;
}

function updateObjects(dt) {
  for (let i = 0; i < game.objects.length; i += 1) {
    const o = game.objects[i];
    if (o.sliced) continue;
    const gravity = ITEM_GRAVITY;
    if (o.kind === "boss") {
      if (!o.bossVoiceFinished && Number.isFinite(o.bossVoiceEndAt) && game.elapsed >= o.bossVoiceEndAt) {
        o.bossVoiceFinished = true;
      }
      o.bossShakeTime = Math.max(0, (o.bossShakeTime || 0) - dt);
      o.bossShakeAmp *= 0.92;

      const tx = game.width * 0.5 + Math.sin(game.elapsed * 1.1 + o.bossMoveSeed) * Math.min(game.width * 0.07, 46);
      const ty = game.height * 0.39 + Math.sin(game.elapsed * 1.8 + o.bossMoveSeed * 0.7) * Math.min(game.height * 0.024, 14);
      o.vx += (tx - o.x) * dt * 2.05;
      o.vy += (ty - o.y) * dt * 1.8;
      o.vx *= 0.95;
      o.vy *= 0.95;
      o.x += o.vx * dt * 48;
      o.y += o.vy * dt * 48;
      const minX = o.size * 0.96;
      const maxX = game.width - o.size * 0.96;
      const minY = o.size * 0.78;
      const maxY = game.height * 0.56;
      o.x = clamp(o.x, minX, maxX);
      o.y = clamp(o.y, minY, maxY);
      o.vx *= 0.986;
      o.vy *= 0.986;
    } else {
      o.vy += gravity * dt;
      o.x += o.vx * dt;
      o.y += o.vy * dt;
      if ((o.x < o.size && o.vx < 0) || (o.x > game.width - o.size && o.vx > 0)) {
        o.vx *= -0.82;
      }
      o.vx *= 0.997;
      o.angle += o.rot * dt * 4;
    }
    o.hitCooldown = Math.max(0, o.hitCooldown - dt);
    if (!o.enteredArena && o.y + o.size < game.height - 20) {
      o.enteredArena = true;
    }
  }

  let write = 0;
  for (let i = 0; i < game.objects.length; i += 1) {
    const o = game.objects[i];
    if (o.sliced) continue;
    if (o.kind === "boss") {
      game.objects[write] = o;
      write += 1;
      continue;
    }
    if (o.enteredArena && o.y - o.size > game.height + 8) {
      continue;
    }
    game.objects[write] = o;
    write += 1;
  }
  game.objects.length = write;
}

function updateFragments(dt) {
  const gravity = ITEM_GRAVITY * 1.12;
  let write = 0;
  for (let i = 0; i < game.fragments.length; i += 1) {
    const f = game.fragments[i];
    const g = gravity * (f.gravityScale || 1);
    f.vy += g * dt;
    f.vx *= 1 - dt * 1.8;
    f.vy *= 1 - dt * 0.5;
    f.x += f.vx * dt;
    f.y += f.vy * dt;
    f.wobblePhase += (f.wobbleSpeed || 10) * dt;
    f.angle += f.rot * dt + Math.sin(f.wobblePhase) * (f.wobbleAmp || 0.05) * dt * 8;
    f.life -= dt;
    if (f.life <= 0 || f.y - f.size >= game.height + 180) continue;
    game.fragments[write] = f;
    write += 1;
  }
  game.fragments.length = write;
}

function updateParticles(dt) {
  let write = 0;
  for (let i = 0; i < game.particles.length; i += 1) {
    const p = game.particles[i];
    p.vy += 680 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.life -= dt;
    if (p.life <= 0) {
      releaseParticle(p);
      continue;
    }
    game.particles[write] = p;
    write += 1;
  }
  game.particles.length = write;
}

function updateEffects(dt) {
  let write = 0;
  for (let i = 0; i < game.effects.length; i += 1) {
    const fx = game.effects[i];
    if (fx.delay > 0) {
      fx.delay -= dt;
      game.effects[write] = fx;
      write += 1;
      continue;
    }
    fx.life -= dt;
    if (fx.life > 0) {
      game.effects[write] = fx;
      write += 1;
    } else {
      releaseEffect(fx);
    }
  }
  game.effects.length = write;
}

function drawParticles() {
  const fastMode = game.lowDetailMode || game.particles.length >= PARTICLE_FAST_RENDER_THRESHOLD;
  for (let i = 0; i < game.particles.length; i += 1) {
    const p = game.particles[i];
    const alpha = Math.max(0, p.life / p.maxLife);
    ctx.fillStyle = colorWithAlpha(p.color, alpha);
    const r = p.radius * alpha;
    if (fastMode) {
      ctx.fillRect(p.x - r * 0.55, p.y - r * 0.55, r * 1.1, r * 1.1);
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawCutEdge(x, h, side, alpha = 1) {
  ctx.shadowBlur = 0;
  ctx.strokeStyle = `rgba(255,255,255,${0.9 * alpha})`;
  ctx.lineWidth = 1.7;
  ctx.beginPath();
  ctx.moveTo(x, -h * 0.48);
  ctx.lineTo(x, h * 0.48);
  ctx.stroke();
}

function drawCapsuleFragment(f) {
  const side = f.side;
  const w = f.size * 2.1;
  const h = f.size * 1.06;
  const x0 = side > 0 ? 0 : -w / 2;
  const ww = w / 2;
  const grad = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
  grad.addColorStop(0, "#ffc9d0");
  grad.addColorStop(0.5, "#fff");
  grad.addColorStop(1, "#8de3ff");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(x0, -h / 2, ww, h, h / 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.72)";
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.3)";
  ctx.beginPath();
  ctx.ellipse(x0 + ww * 0.48, -h * 0.16, ww * 0.18, h * 0.14, 0, 0, Math.PI * 2);
  ctx.fill();
  drawCutEdge(side > 0 ? x0 : x0 + ww, h, side);
}

function drawTabletFragment(f) {
  const side = f.side;
  const rx = f.size;
  const ry = f.size * 0.84;
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, side > 0 ? -Math.PI / 2 : Math.PI / 2, side > 0 ? Math.PI / 2 : (Math.PI * 3) / 2);
  ctx.closePath();
  const grad = ctx.createLinearGradient(-rx, 0, rx, 0);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(1, "#d9e7fa");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = "rgba(133,166,210,0.84)";
  ctx.lineWidth = 1.6;
  ctx.stroke();
  for (let i = 0; i < 4; i += 1) {
    ctx.fillStyle = "rgba(180, 198, 220, 0.35)";
    ctx.beginPath();
    ctx.arc((i - 1.5) * (rx * 0.22), (i % 2 === 0 ? -1 : 1) * ry * 0.18, 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
  drawCutEdge(0, ry * 2, side);
}

function drawSoftgelFragment(f) {
  const side = f.side;
  const w = f.size * 1.72;
  const h = f.size * 1.02;
  const x0 = side > 0 ? 0 : -w / 2;
  const ww = w / 2;
  const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  grad.addColorStop(0, "#ffe8a6");
  grad.addColorStop(1, "#ff915f");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(x0, -h / 2, ww, h, h / 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 239, 192, 0.75)";
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.ellipse(x0 + ww * 0.36, -h * 0.12, ww * 0.17, h * 0.14, -0.3, 0, Math.PI * 2);
  ctx.fill();
  drawCutEdge(side > 0 ? x0 : x0 + ww, h, side, 0.85);
}

function drawCapletFragment(f) {
  const side = f.side;
  const w = f.size * 2.22;
  const h = f.size * 0.92;
  const x0 = side > 0 ? 0 : -w / 2;
  const ww = w / 2;
  const grad = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
  grad.addColorStop(0, "#d0efff");
  grad.addColorStop(1, "#f6fbff");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(x0, -h / 2, ww, h, h / 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(148, 185, 210, 0.86)";
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.strokeStyle = "rgba(126, 168, 196, 0.75)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(x0 + ww * 0.35, -h * 0.3);
  ctx.lineTo(x0 + ww * 0.35, h * 0.3);
  ctx.stroke();
  drawCutEdge(side > 0 ? x0 : x0 + ww, h, side);
}

function drawBlisterStripFragment(f) {
  const side = f.side;
  const w = f.size * 2.28;
  const h = f.size * 1.2;
  const x0 = side > 0 ? 0 : -w / 2;
  const ww = w / 2;
  const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  grad.addColorStop(0, "#e9f5ff");
  grad.addColorStop(1, "#91b9de");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(x0, -h / 2, ww, h, 9);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.76)";
  ctx.lineWidth = 1.6;
  ctx.stroke();
  for (let i = 0; i < 2; i += 1) {
    const bx = x0 + ww * (0.24 + i * 0.34);
    ctx.fillStyle = "rgba(245,252,255,0.9)";
    ctx.beginPath();
    ctx.ellipse(bx, 0, h * 0.16, h * 0.22, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  drawCutEdge(side > 0 ? x0 : x0 + ww, h, side);
}

function drawPackFragment(f, accent, title) {
  const side = f.side;
  const w = f.size * 2.16;
  const h = f.size * 1.42;
  const x0 = side > 0 ? 0 : -w / 2;
  const ww = w / 2;
  const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  grad.addColorStop(0, "#f8fcff");
  grad.addColorStop(1, "#dceaf6");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(x0, -h / 2, ww, h, 9);
  ctx.fill();
  ctx.strokeStyle = "rgba(178,198,218,0.9)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.fillRect(x0 + 1, -h / 2 + 2, ww - 2, h * 0.2);
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.font = `${Math.max(7, Math.floor(h * 0.15))}px Trebuchet MS`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const txt = side > 0 ? title.slice(0, 6) : title.slice(-6);
  ctx.fillText(txt, x0 + 3, -h * 0.36);
  drawCutEdge(side > 0 ? x0 : x0 + ww, h, side, 0.86);
}

function drawShardFragment(f) {
  const s = f.size;
  ctx.fillStyle = "rgba(240,248,255,0.9)";
  ctx.beginPath();
  ctx.moveTo(-s * 0.6, -s * 0.4);
  ctx.lineTo(s * 0.7, -s * 0.18);
  ctx.lineTo(s * 0.35, s * 0.6);
  ctx.lineTo(-s * 0.65, s * 0.35);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "rgba(182, 208, 230, 0.9)";
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawItemAtOriginByType(type, size) {
  if (assetSystem.drawTypeAtOrigin(ctx, type, size)) return;
  const stub = { x: 0, y: 0, angle: 0, size, kind: "pill", glowSeed: 0, type };
  if (type === "capsule") drawCapsule(stub);
  else if (type === "capsuleSun") drawColorCapsule(stub, "#ffd34d", "#ff9f36");
  else if (type === "capsuleBerry") drawColorCapsule(stub, "#ff6d95", "#8d7bff");
  else if (type === "capsuleMint") drawColorCapsule(stub, "#62e3a9", "#57c4ff");
  else if (type === "capsuleTilidin") drawColorCapsule(stub, "#ffd7ac", "#ff9d66");
  else if (type === "capsulePropofol") drawColorCapsule(stub, "#f3fcff", "#88c8d6");
  else if (type === "tablet") drawTablet(stub);
  else if (type === "tabletAspirin") drawColorTablet(stub, "#f5f8ff", "rgba(142, 165, 205, 0.76)");
  else if (type === "tabletPink") drawColorTablet(stub, "#ff95bb", "rgba(214,112,156,0.72)");
  else if (type === "tabletLime") drawColorTablet(stub, "#d7ff7f", "rgba(145,190,86,0.7)");
  else if (type === "tabletCetirizinMini") drawColorTablet(stub, "#d8ecff", "rgba(119, 156, 198, 0.75)");
  else if (type === "tabletCetirizinGlobuli") drawColorTablet(stub, "#d8ecff", "rgba(119, 156, 198, 0.75)");
  else if (type === "globuliOrb") drawGlobuliOrb(stub);
  else if (type === "tabletVomex") drawColorTablet(stub, "#ffc8e5", "rgba(184,102,152,0.72)");
  else if (type === "tabletBuscopan") drawColorTablet(stub, "#ccf1bc", "rgba(104,160,92,0.72)");
  else if (type === "viagraBlue") drawViagraBlue(stub);
  else if (type === "softgel") drawSoftgel(stub);
  else if (type === "softgelOmega") drawOmegaSoftgel(stub);
  else if (type === "softgelImupret") drawColorCapsule(stub, "#d2a06f", "#8d5d35");
  else if (type === "insulinSyringe") drawInsulinSyringe(stub);
  else if (type === "caplet") drawCaplet(stub);
  else if (type === "capletIbuprofen") drawIbuprofenCaplet(stub);
  else if (type === "blisterStrip") drawBlisterStrip(stub);
  else if (type === "packAspirin") drawPackAspirin(stub);
  else if (type === "packIbuprofen") drawPackIbuprofen(stub);
  else if (type === "packCetirizin") drawPackCetirizin(stub);
  else if (type === "packAntibiotika") drawPackAntibiotika(stub);
  else if (type === "packInsulin") drawPackInsulin(stub);
  else if (type === "packViagra") drawPackViagra(stub);
  else if (type === "packOmega3") drawPackOmega3(stub);
  else if (type === "packTilidin") drawPackTilidin(stub);
  else if (type === "packPropofol") drawPackPropofol(stub);
  else if (type === "packVomex") drawPackVomex(stub);
  else if (type === "packBuscopan") drawPackBuscopan(stub);
  else if (type === "packImupret") drawPackImupret(stub);
  else if (type === "packGlobuli") drawPackCetirizin(stub);
  else drawCapsule(stub);
}

function traceItemShapePath(type, size) {
  if (assetSystem.traceShapePath(ctx, type, size)) return;
  if (type === "capsule" || type.startsWith("capsule")) {
    const w = size * 2.2;
    const h = size * 1.1;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, h / 2);
    return;
  }
  if (type === "tablet" || type.startsWith("tablet")) {
    ctx.beginPath();
    ctx.ellipse(0, 0, size, size * 0.84, 0, 0, Math.PI * 2);
    return;
  }
  if (type === "viagraBlue") {
    const w = size * 1.74;
    const h = size * 1.06;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, h * 0.42);
    return;
  }
  if (type.startsWith("softgel")) {
    ctx.beginPath();
    ctx.ellipse(0, 0, (size * 1.7) / 2, (size * 1.02) / 2, 0, 0, Math.PI * 2);
    return;
  }
  if (type === "insulinSyringe") {
    const w = size * 2.1;
    const h = size * 0.64;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, h * 0.3);
    return;
  }
  if (type === "caplet" || type.startsWith("caplet")) {
    const w = size * 2.35;
    const h = size * 0.92;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, h / 2);
    return;
  }
  if (type === "blisterStrip") {
    const w = size * 2.28;
    const h = size * 1.2;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, 10);
    return;
  }
  if (String(type).startsWith("pack")) {
    const w = size * 2.18;
    const h = size * 1.45;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, 10);
    return;
  }
  const w = size * 2.2;
  const h = size * 1.1;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, h / 2);
}

function clipMainFragmentHalf(f) {
  const side = f.side >= 0 ? 1 : -1;
  const baseNX = f.cutNX ?? 1;
  const baseNY = f.cutNY ?? 0;
  const nx = baseNX * side;
  const ny = baseNY * side;
  const d = (f.cutOffset ?? 0) * side;
  const tx = -ny;
  const ty = nx;
  const far = f.size * 8;
  const lx = nx * d;
  const ly = ny * d;
  const p1x = lx + tx * far;
  const p1y = ly + ty * far;
  const p2x = lx - tx * far;
  const p2y = ly - ty * far;
  const ex = nx * far * 2;
  const ey = ny * far * 2;

  ctx.beginPath();
  ctx.moveTo(p1x, p1y);
  ctx.lineTo(p2x, p2y);
  ctx.lineTo(p2x + ex, p2y + ey);
  ctx.lineTo(p1x + ex, p1y + ey);
  ctx.closePath();
  ctx.clip();
}

function clipFragmentToItemShape(f) {
  traceItemShapePath(f.type, f.size);
  ctx.clip();
}

function drawDynamicCutEdge(f, alpha = 1) {
  const img = assetSystem.getImageRecordByType(f?.type);
  if (img?.ready) return;
  const nx = f.cutNX ?? 1;
  const ny = f.cutNY ?? 0;
  const d = f.cutOffset ?? 0;
  const tx = -ny;
  const ty = nx;
  const longShape = f.type === "capsule" || f.type === "caplet" || f.type === "blisterStrip" || String(f.type).startsWith("pack");
  const span = f.size * (longShape ? 1.45 : 1.2);
  const cx = nx * d;
  const cy = ny * d;

  ctx.save();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = `rgba(255,255,255,${0.88 * alpha})`;
  ctx.lineWidth = 1.7;
  ctx.beginPath();
  ctx.moveTo(cx + tx * span, cy + ty * span);
  ctx.lineTo(cx - tx * span, cy - ty * span);
  ctx.stroke();

  ctx.strokeStyle = `rgba(180,224,255,${0.45 * alpha})`;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(cx + tx * (span * 0.72), cy + ty * (span * 0.72));
  ctx.lineTo(cx - tx * (span * 0.72), cy - ty * (span * 0.72));
  ctx.stroke();
  ctx.restore();
}

function getFastFragmentColors(type) {
  if (String(type).startsWith("pack")) return { a: "#f6fbff", b: "#d8e7f3", stroke: "rgba(170,197,222,0.9)" };
  if (type === "blisterStrip") return { a: "#e9f6ff", b: "#9ec3e2", stroke: "rgba(165,199,226,0.9)" };
  if (type === "viagraBlue") return { a: "#b9dbff", b: "#3b83d6", stroke: "rgba(115,166,219,0.92)" };
  if (type === "tabletVomex") return { a: "#ffd3e9", b: "#ef98c8", stroke: "rgba(194,122,163,0.92)" };
  if (type === "tabletBuscopan") return { a: "#d7f4ca", b: "#99d489", stroke: "rgba(118,172,107,0.9)" };
  if (type === "capsuleTilidin") return { a: "#ffe2c0", b: "#ffab77", stroke: "rgba(218,165,128,0.9)" };
  if (type === "capsulePropofol") return { a: "#f6fdff", b: "#9fd3de", stroke: "rgba(133,182,194,0.9)" };
  if (type === "softgelImupret") return { a: "#e0b07f", b: "#9a653e", stroke: "rgba(152,103,70,0.9)" };
  if (type === "tabletPink") return { a: "#ffc6de", b: "#ff8cb8", stroke: "rgba(226,142,182,0.92)" };
  if (type === "tabletLime") return { a: "#e5ff9b", b: "#b8e069", stroke: "rgba(166,197,97,0.9)" };
  if (type === "tabletCetirizinMini") return { a: "#eff7ff", b: "#b9d4ee", stroke: "rgba(145,174,206,0.9)" };
  if (type === "tabletCetirizinGlobuli") return { a: "#eff7ff", b: "#b9d4ee", stroke: "rgba(145,174,206,0.9)" };
  if (type === "softgelOmega") return { a: "#f6d5a6", b: "#925632", stroke: "rgba(155,102,72,0.9)" };
  if (type === "softgel") return { a: "#ffe9b0", b: "#ff9d64", stroke: "rgba(255,182,126,0.9)" };
  if (type === "capletIbuprofen") return { a: "#fff0df", b: "#d49b6d", stroke: "rgba(196,145,101,0.9)" };
  if (type === "caplet") return { a: "#f9fdff", b: "#bfdcf2", stroke: "rgba(150,187,212,0.9)" };
  if (type === "insulinSyringe") return { a: "#d8eeff", b: "#84bbdf", stroke: "rgba(126,170,203,0.9)" };
  if (type.startsWith("capsule")) return { a: "#ffd2bc", b: "#8ddfff", stroke: "rgba(198,221,240,0.9)" };
  return { a: "#ffffff", b: "#d9e7fa", stroke: "rgba(133,166,210,0.9)" };
}

function drawFastMainFragment(f, alpha = 1, ultraMode = false) {
  const tone = getFastFragmentColors(f.type);
  ctx.save();
  clipFragmentToItemShape(f);
  clipMainFragmentHalf(f);
  const grad = ctx.createLinearGradient(-f.size, -f.size * 0.6, f.size, f.size * 0.6);
  grad.addColorStop(0, tone.a);
  grad.addColorStop(1, tone.b);
  ctx.fillStyle = grad;
  traceItemShapePath(f.type, f.size);
  ctx.fill();
  ctx.strokeStyle = tone.stroke;
  ctx.lineWidth = ultraMode ? 1.05 : 1.35;
  traceItemShapePath(f.type, f.size);
  ctx.stroke();
  ctx.restore();
  if (!ultraMode) drawDynamicCutEdge(f, alpha * 0.92);
}

function drawPillFragment(f, fastMode = false, ultraMode = false) {
  const alpha = Math.max(0, f.life / f.maxLife);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(f.x, f.y);
  ctx.rotate(f.angle);
  if (!ultraMode) {
    ctx.shadowColor = "rgba(7, 21, 36, 0.35)";
    ctx.shadowBlur = fastMode ? 4 : 8;
    ctx.shadowOffsetY = fastMode ? 2 : 3;
  }

  if (f.fragmentClass === "shard") {
    drawShardFragment(f);
  } else if (fastMode) {
    drawFastMainFragment(f, alpha, ultraMode);
  } else {
    ctx.save();
    clipFragmentToItemShape(f);
    clipMainFragmentHalf(f);
    drawItemAtOriginByType(f.type, f.size);
    drawDynamicCutEdge(f, alpha);
    ctx.restore();
  }

  ctx.restore();
}

function drawFragments() {
  const count = game.fragments.length;
  const fastMode = game.lowDetailMode || count >= FRAGMENT_FAST_RENDER_THRESHOLD;
  const ultraMode = count >= FRAGMENT_FAST_RENDER_THRESHOLD + 80;
  for (let i = 0; i < count; i += 1) {
    drawPillFragment(game.fragments[i], fastMode, ultraMode);
  }
}

function drawEffects() {
  for (const fx of game.effects) {
    if (fx.delay > 0) continue;
    if (fx.type === "shockwave") {
      const t = 1 - Math.max(0, fx.life / fx.maxLife);
      const radius = fx.startR + (fx.endR - fx.startR) * t;
      const alpha = Math.max(0, 1 - t) * 0.8;
      ctx.strokeStyle = colorWithAlpha(fx.color, alpha);
      ctx.lineWidth = fx.width * (1 - t * 0.55);
      ctx.beginPath();
      ctx.arc(fx.x, fx.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      continue;
    }
    if (fx.type === "pillHit") {
      const t = 1 - Math.max(0, fx.life / fx.maxLife);
      const radius = fx.startR + (fx.endR - fx.startR) * t;
      const alpha = (1 - t) * (1 - t) * 0.34;
      const glow = ctx.createRadialGradient(fx.x, fx.y, 0, fx.x, fx.y, radius * 1.28);
      glow.addColorStop(0, colorWithAlpha("#e9fbff", alpha));
      glow.addColorStop(0.55, colorWithAlpha("#a5e9ff", alpha * 0.48));
      glow.addColorStop(1, colorWithAlpha("#a5e9ff", 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(fx.x, fx.y, radius * 1.28, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function colorWithAlpha(hex, alpha) {
  if (!hex.startsWith("#") || (hex.length !== 7 && hex.length !== 4)) {
    return `rgba(255,255,255,${alpha})`;
  }
  let r;
  let g;
  let b;
  if (hex.length === 7) {
    r = parseInt(hex.slice(1, 3), 16);
    g = parseInt(hex.slice(3, 5), 16);
    b = parseInt(hex.slice(5, 7), 16);
  } else {
    r = parseInt(hex[1] + hex[1], 16);
    g = parseInt(hex[2] + hex[2], 16);
    b = parseInt(hex[3] + hex[3], 16);
  }
  return `rgba(${r},${g},${b},${alpha})`;
}

function createBackgroundLayerCanvas(width, height) {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}

function getBackgroundStaticContext() {
  const width = Math.max(1, Math.floor(game.width * game.dpr));
  const height = Math.max(1, Math.floor(game.height * game.dpr));
  if (!bgStaticLayer.canvas || bgStaticLayer.width !== width || bgStaticLayer.height !== height) {
    const c = createBackgroundLayerCanvas(width, height);
    bgStaticLayer.canvas = c;
    bgStaticLayer.ctx = c.getContext("2d");
    bgStaticLayer.width = width;
    bgStaticLayer.height = height;
    bgStaticLayer.dirty = true;
  }
  if (!bgStaticLayer.ctx) return null;
  return bgStaticLayer.ctx;
}

function renderStaticBackgroundLayer() {
  const bctx = getBackgroundStaticContext();
  if (!bctx || game.width <= 0 || game.height <= 0) return;
  const dpr = game.dpr || 1;
  bctx.setTransform(1, 0, 0, 1, 0, 0);
  bctx.clearRect(0, 0, bgStaticLayer.width, bgStaticLayer.height);
  bctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const grad = bctx.createLinearGradient(0, 0, 0, game.height);
  grad.addColorStop(0, "#0a2a3f");
  grad.addColorStop(0.55, "#145173");
  grad.addColorStop(1, "#0b2b43");
  bctx.fillStyle = grad;
  bctx.fillRect(0, 0, game.width, game.height);

  const floorY = game.height * 0.8;
  bctx.fillStyle = "rgba(5, 17, 30, 0.35)";
  bctx.fillRect(0, floorY, game.width, game.height - floorY);

  const shelfRows = 3;
  for (let row = 0; row < shelfRows; row += 1) {
    const y = floorY - row * (game.height * 0.16) - 40;
    bctx.fillStyle = "rgba(198, 235, 255, 0.13)";
    bctx.fillRect(0, y, game.width, 7);
    bctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    bctx.fillRect(0, y - 1, game.width, 1);

    const itemCount = Math.max(9, Math.floor(game.width / 52));
    for (let i = 0; i < itemCount; i += 1) {
      const x = i * (game.width / itemCount) + 10;
      const kind = (i + row) % 5;

      if (kind === 0 || kind === 3) {
        const bw = 20 + ((i + row) % 3) * 5;
        const bh = 26 + ((i + row * 2) % 4) * 4;
        const by = y - bh;
        const bookGrad = bctx.createLinearGradient(x, by, x + bw, by + bh);
        bookGrad.addColorStop(0, "rgba(221, 241, 255, 0.22)");
        bookGrad.addColorStop(1, "rgba(154, 199, 232, 0.22)");
        bctx.fillStyle = bookGrad;
        bctx.beginPath();
        bctx.roundRect(x, by, bw, bh, 4);
        bctx.fill();
        bctx.strokeStyle = "rgba(215, 240, 255, 0.18)";
        bctx.lineWidth = 1;
        bctx.stroke();
        bctx.fillStyle = "rgba(232, 249, 255, 0.34)";
        bctx.fillRect(x + 2, by + 3, bw - 4, 4);
        bctx.fillStyle = "rgba(220, 245, 255, 0.38)";
        bctx.font = `${Math.max(6, Math.floor(bh * 0.18))}px Trebuchet MS`;
        bctx.textAlign = "left";
        bctx.textBaseline = "middle";
        bctx.fillText(BG_MED_LABELS[(i + row) % BG_MED_LABELS.length], x + 3, by + bh * 0.58);
      } else if (kind === 1) {
        const bw = 14 + ((i + row) % 3) * 3;
        const bh = 30 + ((i + row) % 4) * 3;
        const by = y - bh;
        bctx.fillStyle = "rgba(163, 218, 247, 0.2)";
        bctx.beginPath();
        bctx.roundRect(x + 3, by, bw, bh, 4);
        bctx.fill();
        bctx.fillStyle = "rgba(224, 248, 255, 0.24)";
        bctx.fillRect(x + 6, by + 5, bw - 6, 5);
        bctx.fillStyle = "rgba(198, 239, 255, 0.2)";
        bctx.fillRect(x + 7, by + bh * 0.52, bw - 8, 4);
      } else if (kind === 2) {
        const bw = 25;
        const bh = 18;
        const by = y - bh - 2;
        bctx.fillStyle = "rgba(185, 227, 252, 0.2)";
        bctx.beginPath();
        bctx.roundRect(x, by, bw, bh, 4);
        bctx.fill();
        for (let c = 0; c < 3; c += 1) {
          bctx.fillStyle = "rgba(237, 250, 255, 0.42)";
          bctx.beginPath();
          bctx.arc(x + 6 + c * 7, by + 9, 2.2, 0, Math.PI * 2);
          bctx.fill();
        }
      } else {
        const bw = 12;
        const bh = 24;
        const by = y - bh;
        bctx.fillStyle = "rgba(170, 225, 250, 0.2)";
        bctx.beginPath();
        bctx.roundRect(x + 5, by, bw, bh, 4);
        bctx.fill();
        bctx.fillStyle = "rgba(224, 247, 255, 0.22)";
        bctx.beginPath();
        bctx.moveTo(x + 9, by - 2);
        bctx.lineTo(x + 13, by - 6);
        bctx.lineTo(x + 17, by - 2);
        bctx.closePath();
        bctx.fill();
      }
    }
  }
  bgStaticLayer.dirty = false;
}

function ensureStaticBackgroundLayer() {
  if (bgStaticLayer.dirty || !bgStaticLayer.canvas) {
    renderStaticBackgroundLayer();
  }
}

function drawBackground(time) {
  const t = time * 0.001;
  const bossBlend = clamp(game.bossHueBlend || 0, 0, 1);
  ensureStaticBackgroundLayer();
  if (bgStaticLayer.canvas) {
    ctx.drawImage(bgStaticLayer.canvas, 0, 0, game.width, game.height);
  } else {
    renderStaticBackgroundLayer();
    if (bgStaticLayer.canvas) ctx.drawImage(bgStaticLayer.canvas, 0, 0, game.width, game.height);
  }

  for (let i = 0; i < 10; i += 1) {
    const x = ((i * 129 + t * 16 * (i + 1)) % (game.width + 120)) - 60;
    const y = ((i * 173 + t * 24 * (0.7 + i * 0.1)) % (game.height + 120)) - 60;
    ctx.fillStyle = "rgba(125, 237, 255, 0.05)";
    ctx.beginPath();
    ctx.arc(x, y, 8 + ((i * 7) % 20), 0, Math.PI * 2);
    ctx.fill();
  }

  for (let i = 0; i < 4; i += 1) {
    const cx = ((game.width / 4) * i + t * 14 * (i % 2 === 0 ? 1 : -1) + 120) % (game.width + 120) - 60;
    const cy = game.height * (0.2 + (i % 2) * 0.16);
    const s = 11 + (i % 3) * 4;
    ctx.strokeStyle = "rgba(191, 244, 255, 0.26)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx - s, cy);
    ctx.lineTo(cx + s, cy);
    ctx.moveTo(cx, cy - s);
    ctx.lineTo(cx, cy + s);
    ctx.stroke();
  }

  if (game.frenzyActive) {
    const profile = getFrenzyProfile();
    const pulse = 0.5 + Math.sin(t * 12) * 0.5;
    const baseAlpha = 0.12 + pulse * 0.09;
    const tintWash = ctx.createLinearGradient(0, 0, 0, game.height);
    tintWash.addColorStop(0, colorWithAlpha(profile.tint, baseAlpha + 0.06));
    tintWash.addColorStop(0.5, colorWithAlpha(profile.tint, baseAlpha * 0.72));
    tintWash.addColorStop(1, colorWithAlpha(profile.glow, baseAlpha * 0.52));
    ctx.fillStyle = tintWash;
    ctx.fillRect(0, 0, game.width, game.height);

    const topAura = ctx.createRadialGradient(game.width * 0.5, game.height * 0.16, 12, game.width * 0.5, game.height * 0.16, game.width * 0.82);
    topAura.addColorStop(0, colorWithAlpha(profile.glow, 0.16 + pulse * 0.09));
    topAura.addColorStop(1, colorWithAlpha(profile.glow, 0));
    ctx.fillStyle = topAura;
    ctx.fillRect(0, 0, game.width, game.height);

    const floorAura = ctx.createRadialGradient(game.width * 0.5, game.height * 0.88, 10, game.width * 0.5, game.height * 0.88, game.width * 0.9);
    floorAura.addColorStop(0, colorWithAlpha(profile.tint, 0.15 + pulse * 0.07));
    floorAura.addColorStop(1, colorWithAlpha(profile.tint, 0));
    ctx.fillStyle = floorAura;
    ctx.fillRect(0, 0, game.width, game.height);

    const beamCount = 6;
    ctx.save();
    ctx.translate(game.width / 2, game.height * 0.56);
    for (let i = 0; i < beamCount; i += 1) {
      const a = (i / beamCount) * Math.PI * 2 + t * 0.75;
      ctx.rotate(a);
      ctx.fillStyle = colorWithAlpha(profile.glow, 0.07);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(game.width * 0.68, -20);
      ctx.lineTo(game.width * 0.68, 20);
      ctx.closePath();
      ctx.fill();
      ctx.rotate(-a);
    }
    ctx.restore();
  }

  if (bossBlend > 0.001) {
    const pulse = 0.5 + Math.sin(t * 8) * 0.5;
    const warmAlpha = bossBlend * (0.05 + pulse * 0.07);
    const warmWash = ctx.createLinearGradient(0, 0, 0, game.height);
    warmWash.addColorStop(0, `rgba(255, 184, 96, ${warmAlpha * 0.92})`);
    warmWash.addColorStop(0.6, `rgba(255, 124, 86, ${warmAlpha * 0.78})`);
    warmWash.addColorStop(1, `rgba(246, 90, 62, ${warmAlpha * 0.66})`);
    ctx.fillStyle = warmWash;
    ctx.fillRect(0, 0, game.width, game.height);

    const rays = 8;
    ctx.save();
    ctx.translate(game.width / 2, game.height / 2);
    for (let i = 0; i < rays; i += 1) {
      const a = (i / rays) * Math.PI * 2 + t * 0.6;
      ctx.rotate(a);
      ctx.fillStyle = `rgba(255, 226, 146, ${0.02 + bossBlend * 0.07})`;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(game.width * 0.65, -22);
      ctx.lineTo(game.width * 0.65, 22);
      ctx.closePath();
      ctx.fill();
      ctx.rotate(-a);
    }
    ctx.restore();

    const topWarmAura = ctx.createRadialGradient(game.width * 0.5, game.height * 0.16, 8, game.width * 0.5, game.height * 0.16, game.width * 0.85);
    topWarmAura.addColorStop(0, `rgba(255, 208, 120, ${bossBlend * (0.12 + pulse * 0.08)})`);
    topWarmAura.addColorStop(1, "rgba(255, 208, 120, 0)");
    ctx.fillStyle = topWarmAura;
    ctx.fillRect(0, 0, game.width, game.height);
  }
}

function syncHud(force = false) {
  if (force || hudCache.score !== game.score) {
    scoreValue.textContent = String(game.score);
    hudCache.score = game.score;
  }
  if (force || hudCache.combo !== game.combo) {
    comboValue.textContent = `x${game.combo}`;
    hudCache.combo = game.combo;
  }
  if (force || hudCache.best !== game.best) {
    bestValue.textContent = String(game.best);
    if (startBest) startBest.textContent = String(game.best);
    hudCache.best = game.best;
  }
  if (force || hudCache.lives !== game.lives) {
    livesEl.textContent = "";
    lifeHeartNodes.length = 0;
    for (let i = 0; i < game.lives; i += 1) {
      const lifeIcon = document.createElement("span");
      lifeIcon.className = "life-heart on";
      livesEl.append(lifeIcon);
      lifeHeartNodes.push(lifeIcon);
    }
    hudCache.lives = game.lives;
  }
}

function spawnLoop(dt) {
  if (!game.frenzyActive && !hasActiveBoss() && !hasActiveSpecialPack() && game.elapsed >= game.nextBossTime && game.elapsed >= game.bossBlockUntil) {
    spawnBoss();
    scheduleNextBossTime(game.elapsed);
    game.spawnTimer = 0.55;
    return;
  }
  if (hasActiveBoss()) return;

  if (game.frenzyActive) {
    const frenzyProfile = getFrenzyProfile();
    const frenzySpawnRate = Array.isArray(frenzyProfile.spawnRate) ? frenzyProfile.spawnRate : [FRENZY_SPAWN_DELAY_MIN, FRENZY_SPAWN_DELAY_MAX];
    const frenzyBatchRange = Array.isArray(frenzyProfile.batch) ? frenzyProfile.batch : [FRENZY_BATCH_MIN, FRENZY_BATCH_MAX];
    const frenzySoftCap = Number.isFinite(frenzyProfile.softCap) ? Math.max(6, Math.floor(frenzyProfile.softCap)) : FRENZY_ACTIVE_PILL_SOFT_CAP_RUNTIME;
    game.frenzySpawnTimer -= dt;
    if (game.frenzySpawnTimer > 0) return;
    const activePills = countActivePills();
    if (activePills >= frenzySoftCap) {
      game.frenzySpawnTimer = rand(0.08, 0.12);
      return;
    }
    game.frenzySpawnTimer = rand(frenzySpawnRate[0], frenzySpawnRate[1]);
    const batch = randInt(frenzyBatchRange[0], frenzyBatchRange[1]);
    for (let i = 0; i < batch; i += 1) spawnFrenzyPill();
    return;
  }

  if (!hasActiveSpecialPack() && game.pillsSliced >= game.nextSpecialAt && game.elapsed >= game.specialBlockUntil) {
    spawnSpecialPack();
    const scoreProgress = clamp((game.score - 1000) / 9000, 0, 1);
    const cadence = 1 - scoreProgress * 0.28;
    const nextMin = Math.max(10, Math.round(SPECIAL_PACK_INTERVAL_MIN_RUNTIME * cadence));
    const nextMax = Math.max(nextMin + 2, Math.round(SPECIAL_PACK_INTERVAL_MAX_RUNTIME * cadence));
    game.nextSpecialAt = game.pillsSliced + randInt(nextMin, nextMax);
    game.specialBlockUntil = game.elapsed + rand(9, 14);
    game.spawnTimer = 0.48;
    return;
  }

  // Onboarding pacing: easy and readable opening, then ramp up.
  if (game.elapsed < 15) {
    game.spawnTimer -= dt;
    if (game.spawnTimer > 0) return;

    if (game.elapsed < 4) {
      game.spawnTimer = rand(0.9, 1.2);
      spawnObject({ forceKind: "pill" });
      return;
    }

    if (game.elapsed < 7.2) {
      game.spawnTimer = rand(0.72, 1.02);
      spawnObject({ forceKind: "pill" });
      return;
    }

    if (!game.earlyHazardShown) {
      game.earlyHazardShown = true;
      game.spawnTimer = rand(0.74, 0.96);
      spawnObject({ forceKind: "virus" });
      return;
    }

    if (game.elapsed < 10.8) {
      game.spawnTimer = rand(0.56, 0.84);
      spawnObject({ forceKind: Math.random() < 0.92 ? "pill" : "virus" });
      return;
    }

    game.spawnTimer = rand(0.4, 0.68);
    const batch = Math.random() < 0.28 ? 2 : 1;
    for (let i = 0; i < batch; i += 1) {
      spawnObject({ forceKind: Math.random() < 0.9 ? "pill" : null });
    }
    return;
  }

  if (game.lullTimer > 0) {
    game.lullTimer -= dt;
    return;
  }

  game.spawnTimer -= dt;
  if (game.spawnTimer > 0) return;

  const baseDelayMin =
    game.elapsed < 3
      ? 0.9
      : game.elapsed < 12
      ? 0.5
      : game.elapsed < 30
      ? 0.38
      : Math.max(0.28, 0.44 - game.difficulty * 0.01);
  const baseDelayMax =
    game.elapsed < 3
      ? 1.25
      : game.elapsed < 12
      ? 0.9
      : game.elapsed < 30
      ? 0.72
      : Math.max(0.5, 0.78 - game.difficulty * 0.02);
  game.spawnTimer = rand(baseDelayMin, baseDelayMax);

  const lullChance = game.elapsed < 12 ? 0.28 : game.elapsed < 30 ? 0.2 : 0.14;
  if (Math.random() < lullChance) {
    game.lullTimer = game.elapsed < 12 ? rand(0.4, 0.95) : rand(0.3, 0.8);
  }

  const batchChance = game.elapsed < 5 ? 0 : game.elapsed < 14 ? 0.1 : game.elapsed < 30 ? 0.18 : 0.24;
  const batch = Math.random() < batchChance ? 2 : 1;
  for (let i = 0; i < batch; i += 1) spawnObject();
}

function finishGame({ playGameOverSfx = true } = {}) {
  if (!game.running) return;
  game.running = false;
  endFrenzy();
  app.classList.remove("playing");
  app.classList.remove("show-start-best");
  audio.stopMusic();
  if (playGameOverSfx) audio.playGameOver();
  if (game.score > game.best) {
    game.best = game.score;
    localStorage.setItem(BEST_KEY, String(game.best));
  }
  syncHud();
  finalScore.textContent = String(game.score);
  finalBest.textContent = String(game.best);
  gameOverScreen.classList.add("visible");
}

function startGame() {
  audio.startMusic();
  if (game.introRaf) {
    cancelAnimationFrame(game.introRaf);
    game.introRaf = 0;
  }
  game.running = true;
  game.introRunning = false;
  endFrenzy();
  app.classList.add("playing");
  app.classList.remove("show-start-best");
  game.objects = [];
  game.fragments = [];
  game.particles = [];
  game.effects = [];
  game.trails = [];
  game.score = 0;
  game.combo = 1;
  game.lives = game.maxLives;
  game.flashTimer = 0;
  game.flashPower = 0;
  game.virusFlashTimer = 0;
  game.virusFlashPower = 0;
  game.paralysisTimer = 0;
  game.bossRewardTimer = 0;
  game.bossRewardPoints = 0;
  game.bossRapidTimer = 0;
  game.bossRapidText = "";
  game.bossRapidMult = 1;
  game.specialRewardTimer = 0;
  game.specialRewardPoints = 0;
  game.specialRewardLabel = "";
  game.specialRewardGlow = "#ffe19c";
  game.bossHueBlend = 0;
  game.shakeTimer = 0;
  game.shakePower = 0;
  game.spawnTimer = 0.15;
  game.lullTimer = 0;
  game.lastCutAt = 0;
  game.lastTime = performance.now();
  game.elapsed = 0;
  game.pillsSliced = 0;
  game.nextBossTime = rand(10, 14);
  game.bossBlockUntil = 0;
  game.nextSpecialAt = randInt(SPECIAL_PACK_START_MIN_RUNTIME, SPECIAL_PACK_START_MAX_RUNTIME);
  game.specialBlockUntil = 0;
  game.specialCycleIndex = 0;
  game.specialPacksSinceBonus = 0;
  game.earlyHazardShown = false;
  game.firstBossHandled = false;
  game.frenzyActive = false;
  game.frenzyType = "";
  game.frenzyEndAt = 0;
  game.frenzySpawnTimer = 0;
  game.recutBlockedUntil = 0;
  game.loadScore = 0;
  game.lowDetailMode = false;
  game.pendingScorePopup = 0;
  game.lastScorePopupAt = 0;
  game.difficulty = 1;
  clearScorePopups();
  pointer.active = false;
  pointer.pointerId = null;
  pointer.moved = false;
  pointer.hasPending = false;
  pointer.lastMoveAt = 0;
  resetSwipeComboTracking();
  if (perf.enabled) {
    perf.index = 0;
    perf.filled = 0;
    perf.worstMs = 0;
    perf.worstAt = 0;
    perf.current = null;
    perf.lastHudAt = 0;
    if (perf.hudEl) perf.hudEl.textContent = "Perf: starte Messung...";
  }

  startScreen.classList.remove("visible");
  gameOverScreen.classList.remove("visible");
  setHudVisible(true);
  syncHud(true);
  loop(game.lastTime);
}

function updateDifficulty() {
  game.difficulty = 1 + Math.floor(game.score / 180) + Math.floor(game.elapsed / 22);
}

function loop(time) {
  if (!game.running) return;
  perfFrameBegin(time);
  const dt = Math.min(0.033, (time - game.lastTime) / 1000);
  game.lastTime = time;
  game.elapsed += dt;
  if (game.frenzyActive && game.elapsed >= game.frenzyEndAt) {
    endFrenzy();
  }
  game.flashTimer = Math.max(0, game.flashTimer - dt);
  game.virusFlashTimer = Math.max(0, game.virusFlashTimer - dt);
  game.paralysisTimer = Math.max(0, game.paralysisTimer - dt);
  game.bossRewardTimer = Math.max(0, game.bossRewardTimer - dt);
  game.bossArrivalTimer = Math.max(0, game.bossArrivalTimer - dt);
  game.bossRapidTimer = Math.max(0, game.bossRapidTimer - dt);
  game.specialRewardTimer = Math.max(0, game.specialRewardTimer - dt);
  game.shakeTimer = Math.max(0, game.shakeTimer - dt);
  game.flashPower *= 0.92;
  game.virusFlashPower *= 0.86;
  game.shakePower *= 0.9;
  const shakeNow = game.shakeTimer > 0 ? game.shakePower : 0;
  const shakeX = shakeNow > 0 ? Math.sin(time * 0.11) * shakeNow : 0;
  const shakeY = shakeNow > 0 ? Math.cos(time * 0.15) * shakeNow * 0.78 : 0;

  if (performance.now() - game.lastCutAt > 900) {
    game.combo = 1;
  }

  updateDifficulty();
  const bossWasActive = hasActiveBoss();
  let tStage = perfStageStart();
  spawnLoop(dt);
  perfStageEnd("spawnLoop", tStage);
  const bossTargetBlend = hasActiveBoss() ? 1 : 0;
  const bossBlendLerp = Math.min(1, dt * 3.2);
  game.bossHueBlend += (bossTargetBlend - game.bossHueBlend) * bossBlendLerp;
  commitPointerMove();
  tStage = perfStageStart();
  cutCheck();
  perfStageEnd("cutCheck", tStage);
  tStage = perfStageStart();
  updateObjects(dt);
  perfStageEnd("updateObjects", tStage);
  const bossIsActive = hasActiveBoss();
  if (bossWasActive && !bossIsActive) {
    applyPostBossCooldown(game.elapsed);
    if (!game.firstBossHandled) {
      game.firstBossHandled = true;
      game.nextSpecialAt = Math.min(game.nextSpecialAt, game.pillsSliced + randInt(2, 4));
      const quickSpecialAt = game.elapsed + rand(1.0, 2.0);
      if (game.specialBlockUntil > quickSpecialAt) {
        game.specialBlockUntil = quickSpecialAt;
      }
    }
  }
  tStage = perfStageStart();
  updateFragments(dt);
  perfStageEnd("updateFragments", tStage);
  tStage = perfStageStart();
  updateParticles(dt);
  perfStageEnd("updateParticles", tStage);
  tStage = perfStageStart();
  updateEffects(dt);
  perfStageEnd("updateEffects", tStage);
  game.loadScore = game.objects.length + game.fragments.length * 1.45 + game.particles.length * 0.42;
  game.lowDetailMode = game.loadScore >= LOW_DETAIL_LOAD_THRESHOLD;

  tStage = perfStageStart();
  ctx.save();
  if (shakeNow > 0) {
    ctx.translate(shakeX, shakeY);
  }
  drawBackground(time);
  perfStageEnd("drawBackground", tStage);
  tStage = perfStageStart();
  for (const o of game.objects) drawObject(o);
  drawEffects();
  drawFragments();
  drawParticles();
  drawTrail();
  perfStageEnd("drawObjects", tStage);
  ctx.restore();

  tStage = perfStageStart();
  if (game.flashTimer > 0) {
    const alpha = Math.min(0.42, game.flashPower * game.flashTimer * 1.25);
    if (alpha > 0.01) {
      const flashGrad = ctx.createRadialGradient(game.width * 0.5, game.height * 0.4, 10, game.width * 0.5, game.height * 0.4, game.width * 0.7);
      flashGrad.addColorStop(0, `rgba(255,245,204,${alpha})`);
      flashGrad.addColorStop(1, "rgba(255,245,204,0)");
      ctx.fillStyle = flashGrad;
      ctx.fillRect(0, 0, game.width, game.height);
    }
  }

  if (game.virusFlashTimer > 0) {
    const alpha = Math.min(0.58, game.virusFlashPower * game.virusFlashTimer * 2.5);
    if (alpha > 0.01) {
      const red = ctx.createRadialGradient(game.width * 0.5, game.height * 0.5, 8, game.width * 0.5, game.height * 0.5, game.width * 0.86);
      red.addColorStop(0, `rgba(255,66,84,${alpha})`);
      red.addColorStop(1, `rgba(204,20,44,${alpha * 0.72})`);
      ctx.fillStyle = red;
      ctx.fillRect(0, 0, game.width, game.height);
    }
  }

  drawParalysisOverlay();
  drawBossArrivalBanner();
  drawBossRewardBanner();
  drawSpecialRewardBanner();
  drawFrenzyBanner();
  perfStageEnd("drawOverlays", tStage);

  let trailWrite = 0;
  for (let i = 0; i < game.trails.length; i += 1) {
    const pt = game.trails[i];
    if (time - pt.t >= 140) continue;
    game.trails[trailWrite] = pt;
    trailWrite += 1;
  }
  game.trails.length = trailWrite;

  tStage = perfStageStart();
  flushScorePopupBatch(time);
  syncHud();
  perfStageEnd("syncHud", tStage);
  perfFrameEnd(time);
  requestAnimationFrame(loop);
}

function pointToSegmentDistance(px, py, x1, y1, x2, y2) {
  return Math.sqrt(pointToSegmentDistanceSq(px, py, x1, y1, x2, y2));
}

function pointToSegmentDistanceSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) {
    const ox = px - x1;
    const oy = py - y1;
    return ox * ox + oy * oy;
  }
  const inv = 1 / (dx * dx + dy * dy);
  const t = clamp(((px - x1) * dx + (py - y1) * dy) * inv, 0, 1);
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  const ox = px - cx;
  const oy = py - cy;
  return ox * ox + oy * oy;
}

function closestPointOnSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return { x: x1, y: y1, t: 0 };
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return { x: x1 + t * dx, y: y1 + t * dy, t };
}

function resetSwipeComboTracking() {
  pointer.swipePillCuts = 0;
  pointer.swipeXSum = 0;
  pointer.swipeYSum = 0;
  pointer.swipeComboMilestone = 1;
}

function queuePointerMove(clientX, clientY, ts = performance.now()) {
  pointer.pendingX = clientX - canvasBounds.left;
  pointer.pendingY = clientY - canvasBounds.top;
  pointer.pendingAt = ts;
  pointer.hasPending = true;
}

function commitPointerMove(forceInitial = false) {
  if (!pointer.active || !pointer.hasPending) return;
  const x = pointer.pendingX;
  const y = pointer.pendingY;
  const ts = pointer.pendingAt || performance.now();
  pointer.hasPending = false;

  if (forceInitial || (!pointer.moved && pointer.lastMoveAt <= 0)) {
    pointer.x = x;
    pointer.y = y;
    pointer.lastX = x;
    pointer.lastY = y;
    pointer.lastMoveAt = ts;
    pointer.moved = false;
    resetSwipeComboTracking();
  } else {
    pointer.lastX = pointer.x;
    pointer.lastY = pointer.y;
    pointer.x = x;
    pointer.y = y;
    pointer.moved = true;
  }

  game.trails.push({ x, y, t: ts });
  if (game.trails.length > MAX_TRAIL_POINTS) {
    game.trails.splice(0, game.trails.length - MAX_TRAIL_POINTS);
  }
}

function bindInput() {
  canvas.addEventListener("pointerdown", async (e) => {
    if (!e.isPrimary) return;
    if (pointer.active && pointer.pointerId !== null && e.pointerId !== pointer.pointerId) return;
    await audio.unlock();
    preloadBossVoicesFromRoster({ limit: 1 });
    pointer.active = true;
    pointer.pointerId = e.pointerId;
    canvas.setPointerCapture?.(e.pointerId);
    queuePointerMove(e.clientX, e.clientY, performance.now());
    commitPointerMove(true);
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!game.running) return;
    if (!pointer.active) return;
    if (pointer.pointerId !== null && e.pointerId !== pointer.pointerId) return;
    queuePointerMove(e.clientX, e.clientY, performance.now());
  });

  const clearPointer = (e) => {
    if (pointer.pointerId !== null && e?.pointerId !== pointer.pointerId) return;
    if (e?.pointerId !== undefined) {
      try {
        canvas.releasePointerCapture?.(e.pointerId);
      } catch (_) {
        // Ignore pointer capture release errors.
      }
    }
    pointer.active = false;
    pointer.pointerId = null;
    pointer.lastMoveAt = 0;
    pointer.moved = false;
    pointer.hasPending = false;
    resetSwipeComboTracking();
  };

  canvas.addEventListener("pointerup", clearPointer);
  canvas.addEventListener("pointercancel", clearPointer);
  canvas.addEventListener("pointerleave", clearPointer);
}

function bindGestureGuard() {
  const EDGE_PX = 28;
  const isInteractive = () => game.running || game.introRunning;

  const onTouchStart = (e) => {
    if (!isInteractive()) return;
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    gestureGuard.active = true;
    gestureGuard.startX = t.clientX;
    gestureGuard.startY = t.clientY;
    gestureGuard.edgeStart = t.clientX <= EDGE_PX || t.clientX >= game.width - EDGE_PX;
  };

  const onTouchMove = (e) => {
    if (!isInteractive()) return;
    if (!gestureGuard.active || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - gestureGuard.startX;
    const dy = t.clientY - gestureGuard.startY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    // Block edge-swipe navigation gestures as best-effort while playing.
    if (gestureGuard.edgeStart && absX > 7 && absX > absY * 0.75) {
      e.preventDefault();
      return;
    }

    // Also block browser scrolling/bounce during gameplay gestures.
    if (absX > 2 || absY > 2) {
      e.preventDefault();
    }
  };

  const onTouchEnd = () => {
    gestureGuard.active = false;
    gestureGuard.edgeStart = false;
  };

  document.addEventListener("touchstart", onTouchStart, { passive: true });
  document.addEventListener("touchmove", onTouchMove, { passive: false });
  document.addEventListener("touchend", onTouchEnd, { passive: true });
  document.addEventListener("touchcancel", onTouchEnd, { passive: true });
}

startButton.addEventListener("click", async () => {
  await audio.unlock();
  audio.playUiTap();
  preloadBossVoicesFromRoster({ limit: 1 });
  await tryEnterFullscreen();
  await audio.unlock();
  startGame();
});

restartButton.addEventListener("click", async () => {
  await audio.unlock();
  audio.playUiTap();
  preloadBossVoicesFromRoster({ limit: 1 });
  await tryEnterFullscreen();
  await audio.unlock();
  startGame();
});

window.addEventListener("resize", resize);
window.visualViewport?.addEventListener("resize", resize);
window.visualViewport?.addEventListener("scroll", resize);

async function bootstrap() {
  resize();
  ensurePerfHud();
  setLoadingVisible(false);
  introLoadState.active = true;
  introLoadState.done = false;
  setIntroLoadProgress(0.04, "Lade Apotheke...");

  bindInput();
  bindGestureGuard();
  setHudVisible(false);
  syncHud();
  playIntro(showStartScreen);
  try {
    setIntroLoadProgress(0.14, "Lade Assets...");
    await assetSystem.init();

    setIntroLoadProgress(0.52, "Baue Spielobjekte...");
    const runtimeConfig = assetSystem.buildRuntimeConfig({
      pillSpecs: PILL_SPECS,
      specialPackSpecs: SPECIAL_PACK_SPECS,
      frenzyConfig: FRENZY_CONFIG,
      sliceConfig: SLICE_CONFIG
    });
    applyRuntimeContentConfig(runtimeConfig);

    const manifestAudio = assetSystem.getAudioConfig();
    if (manifestAudio) {
      audio.configureManifestAudio(manifestAudio);
      setIntroLoadProgress(0.67, "Lade Musik...");
      await audio.preloadManifestAudio();
    }

    setIntroLoadProgress(0.82, "Synchronisiere Bosse...");
    const bossSources = assetSystem.getBossSources();
    if (bossSources.people.length) BOSS_PEOPLE_ASSETS = uniqueList([...bossSources.people, ...BOSS_PEOPLE_ASSETS]);
    if (bossSources.voices.length) BOSS_VOICE_ASSETS = uniqueList([...bossSources.voices, ...BOSS_VOICE_ASSETS]);

    setIntroLoadProgress(0.9, "Bereite Stimmen vor...");
    await refreshBossMediaRoster();
    const allBossVoices = collectBossVoiceSources(BOSS_MEDIA_ROSTER);
    if (allBossVoices.length) {
      await audio.preloadBossVoices(allBossVoices);
    }
  } catch (_) {
    // Keep the default hardcoded setup when the manifest is unavailable.
  } finally {
    if (ENABLE_BOSS_ROSTER_LIVE_REFRESH) scheduleBossRosterRefresh("idle");
    setIntroLoadProgress(1, "Bereit");
    introLoadState.done = true;
  }

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
}

bootstrap();
