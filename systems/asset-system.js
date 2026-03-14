const SLICE_PRESETS = {
  capsule: { split: 0.46, driftMin: 180, driftMax: 300, lifeMin: 1.2, lifeMax: 1.75, rotMin: 2.8, rotMax: 4.6, shards: 3, gravityScale: 1.02 },
  tablet: { split: 0.34, driftMin: 125, driftMax: 220, lifeMin: 1.0, lifeMax: 1.45, rotMin: 2.2, rotMax: 3.6, shards: 7, gravityScale: 1.18 },
  softgel: { split: 0.5, driftMin: 200, driftMax: 320, lifeMin: 1.25, lifeMax: 1.75, rotMin: 3.2, rotMax: 5.1, shards: 4, gravityScale: 0.95 },
  caplet: { split: 0.38, driftMin: 160, driftMax: 270, lifeMin: 1.15, lifeMax: 1.55, rotMin: 2.6, rotMax: 4.1, shards: 5, gravityScale: 1.06 },
  pack: { split: 0.42, driftMin: 150, driftMax: 245, lifeMin: 1.25, lifeMax: 1.8, rotMin: 2.0, rotMax: 3.4, shards: 8, gravityScale: 1.14 },
  syringe: { split: 0.45, driftMin: 150, driftMax: 260, lifeMin: 1.05, lifeMax: 1.5, rotMin: 2.8, rotMax: 4.6, shards: 5, gravityScale: 1.1 },
  round: { split: 0.36, driftMin: 130, driftMax: 230, lifeMin: 1.0, lifeMax: 1.45, rotMin: 2.3, rotMax: 3.7, shards: 7, gravityScale: 1.16 },
  default: { split: 0.4, driftMin: 140, driftMax: 230, lifeMin: 1.08, lifeMax: 1.52, rotMin: 2.4, rotMax: 3.9, shards: 5, gravityScale: 1.08 }
};

const SHAPE_SIZE_FALLBACK = {
  capsule: { w: 2.2, h: 1.1 },
  tablet: { w: 2.0, h: 1.68 },
  softgel: { w: 1.7, h: 1.02 },
  caplet: { w: 2.35, h: 0.92 },
  pack: { w: 2.18, h: 1.45 },
  syringe: { w: 2.1, h: 0.64 },
  round: { w: 1.9, h: 1.9 },
  default: { w: 2.2, h: 1.1 }
};

function normalizeArray(list) {
  return Array.isArray(list) ? list.filter(Boolean) : [];
}

function uniqueBy(list, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = keyFn(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function inferSliceProfile(gameplayType = "") {
  const t = String(gameplayType);
  if (t.includes("pack")) return "pack";
  if (t.includes("syringe")) return "syringe";
  if (t.includes("softgel")) return "softgel";
  if (t.includes("caplet")) return "caplet";
  if (t.includes("tablet") || t.includes("viagra")) return "tablet";
  if (t.includes("virus")) return "round";
  if (t.includes("blister")) return "pack";
  if (t.includes("capsule")) return "capsule";
  return "default";
}

function cloneObject(obj) {
  return JSON.parse(JSON.stringify(obj || {}));
}

function colorWithAlpha(hex, alpha = 1) {
  const a = Math.max(0, Math.min(1, Number(alpha) || 0));
  const s = String(hex || "");
  if (!s.startsWith("#")) return `rgba(255,255,255,${a})`;
  if (s.length !== 7 && s.length !== 4) return `rgba(255,255,255,${a})`;
  let r;
  let g;
  let b;
  if (s.length === 7) {
    r = parseInt(s.slice(1, 3), 16);
    g = parseInt(s.slice(3, 5), 16);
    b = parseInt(s.slice(5, 7), 16);
  } else {
    r = parseInt(s[1] + s[1], 16);
    g = parseInt(s[2] + s[2], 16);
    b = parseInt(s[3] + s[3], 16);
  }
  return `rgba(${r},${g},${b},${a})`;
}

export class AssetSystem {
  constructor({ manifestUrl = "./assets/manifest.json" } = {}) {
    this.manifestUrl = manifestUrl;
    this.manifest = null;
    this.loaded = false;
    this.definitions = [];
    this.defByType = new Map();
    this.defById = new Map();
    this.imageByType = new Map();
    this.packRushByType = new Map();
  }

  async init() {
    await this.loadManifest();
    this.buildDefinitionIndex();
    await this.preloadImages();
    this.loaded = true;
    return this;
  }

  async loadManifest() {
    try {
      const response = await fetch(this.manifestUrl, { cache: "no-store" });
      if (!response.ok) {
        this.manifest = null;
        return;
      }
      const parsed = await response.json();
      this.manifest = parsed && typeof parsed === "object" ? parsed : null;
    } catch (_) {
      this.manifest = null;
    }
  }

  buildDefinitionIndex() {
    this.definitions = [];
    this.defByType.clear();
    this.defById.clear();
    this.packRushByType.clear();

    if (!this.manifest) return;
    const groups = [
      ["pill", normalizeArray(this.manifest.pills)],
      ["specialPack", normalizeArray(this.manifest.packs)],
      ["hazard", normalizeArray(this.manifest.hazards)]
    ];

    for (const [defaultKind, list] of groups) {
      for (const raw of list) {
        const type = String(raw.gameplayType || raw.id || "").trim();
        if (!type) continue;
        const def = {
          id: String(raw.id || type),
          label: String(raw.label || raw.name || raw.title || ""),
          kind: String(raw.type || defaultKind),
          gameplayType: type,
          image: raw.image ? String(raw.image) : "",
          scale: raw.scale && typeof raw.scale === "object" ? raw.scale : null,
          shadow: raw.shadow && typeof raw.shadow === "object" ? raw.shadow : null,
          sliceProfile: String(raw.sliceProfile || inferSliceProfile(type)),
          slice: raw.slice && typeof raw.slice === "object" ? raw.slice : null,
          spawn: raw.spawn && typeof raw.spawn === "object" ? raw.spawn : null,
          weight: Number.isFinite(raw.weight) ? Number(raw.weight) : null,
          rushKey: raw.rushKey ? String(raw.rushKey) : "",
          fit: String(raw.fit || "contain"),
          sfx: raw.sfx && typeof raw.sfx === "object" ? raw.sfx : null
        };
        this.definitions.push(def);
        this.defByType.set(def.gameplayType, def);
        this.defById.set(def.id, def);
        if (def.kind === "specialPack" && def.rushKey) {
          this.packRushByType.set(def.gameplayType, def.rushKey);
        }
      }
    }
  }

  async preloadImages() {
    const tasks = this.definitions.map((def) => this.ensureImageRecord(def));
    await Promise.all(tasks);
  }

  async ensureImageRecord(def) {
    if (!def || !def.gameplayType || !def.image || this.imageByType.has(def.gameplayType)) return this.imageByType.get(def.gameplayType) || null;

    const rec = {
      src: def.image,
      ready: false,
      failed: false,
      bitmap: null,
      img: null,
      width: 0,
      height: 0,
      contentRect: null
    };

    this.imageByType.set(def.gameplayType, rec);

    const tryImageElement = async () => {
      const img = new Image();
      img.decoding = "async";
      img.crossOrigin = "anonymous";
      img.src = def.image;
      try {
        await (img.decode ? img.decode() : new Promise((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = (err) => reject(err);
        }));
        rec.img = img;
        rec.width = img.naturalWidth || img.width || 0;
        rec.height = img.naturalHeight || img.height || 0;
        rec.ready = rec.width > 0 && rec.height > 0;
        if (rec.ready) {
          rec.contentRect = this.computeContentRect(img, rec.width, rec.height);
        }
      } catch (_) {
        rec.failed = true;
      }
    };

    try {
      if (typeof createImageBitmap === "function") {
        const response = await fetch(def.image, { cache: "force-cache" });
        if (response.ok) {
          const blob = await response.blob();
          const bitmap = await createImageBitmap(blob);
          rec.bitmap = bitmap;
          rec.width = bitmap.width || 0;
          rec.height = bitmap.height || 0;
          rec.ready = rec.width > 0 && rec.height > 0;
          if (rec.ready) {
            rec.contentRect = this.computeContentRect(bitmap, rec.width, rec.height);
          }
          if (rec.ready) return rec;
        }
      }
      await tryImageElement();
    } catch (_) {
      await tryImageElement();
    }

    return rec;
  }

  computeContentRect(source, width, height) {
    const w = Math.max(1, Math.floor(width || 0));
    const h = Math.max(1, Math.floor(height || 0));
    const full = { x: 0, y: 0, w, h };
    if (!source || w <= 1 || h <= 1) return full;
    if (typeof document === "undefined") return full;

    try {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return full;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(source, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      let minX = w;
      let minY = h;
      let maxX = -1;
      let maxY = -1;
      const threshold = 10;

      for (let y = 0; y < h; y += 1) {
        const row = y * w * 4;
        for (let x = 0; x < w; x += 1) {
          const a = data[row + x * 4 + 3];
          if (a <= threshold) continue;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }

      if (maxX < minX || maxY < minY) return full;
      const pad = 1;
      const x = Math.max(0, minX - pad);
      const y = Math.max(0, minY - pad);
      const cw = Math.min(w - x, maxX - minX + 1 + pad * 2);
      const ch = Math.min(h - y, maxY - minY + 1 + pad * 2);
      return { x, y, w: Math.max(1, cw), h: Math.max(1, ch) };
    } catch (_) {
      return full;
    }
  }

  getDefinitionByType(type) {
    return this.defByType.get(String(type || "")) || null;
  }

  getAsset(type) {
    const definition = this.getDefinitionByType(type);
    const image = this.getImageRecordByType(type);
    return { definition, image };
  }

  getAssetById(id) {
    const definition = this.defById.get(String(id || "")) || null;
    if (!definition) return { definition: null, image: null };
    return { definition, image: this.getImageRecordByType(definition.gameplayType) };
  }

  getImageRecordByType(type) {
    return this.imageByType.get(String(type || "")) || null;
  }

  getPackRushKey(packType) {
    return this.packRushByType.get(String(packType || "")) || "";
  }

  getBossSources() {
    const bosses = normalizeArray(this.manifest?.bosses);
    const people = [];
    const voices = [];
    for (const b of bosses) {
      people.push(...normalizeArray(b.people));
      voices.push(...normalizeArray(b.voices));
    }
    return {
      people: uniqueBy(people.map((v) => String(v || "").trim()).filter(Boolean), (v) => v),
      voices: uniqueBy(voices.map((v) => String(v || "").trim()).filter(Boolean), (v) => v)
    };
  }

  getAudioConfig() {
    return this.manifest?.audio && typeof this.manifest.audio === "object" ? this.manifest.audio : null;
  }

  getSpawnDefaults() {
    const defaults = this.manifest?.spawnDefaults;
    if (!defaults || typeof defaults !== "object") return null;
    return {
      specialStart: Array.isArray(defaults.specialStart) ? defaults.specialStart.slice(0, 2) : null,
      specialInterval: Array.isArray(defaults.specialInterval) ? defaults.specialInterval.slice(0, 2) : null,
      frenzySoftCap: Number.isFinite(defaults.frenzySoftCap) ? defaults.frenzySoftCap : null
    };
  }

  buildRuntimeConfig({ pillSpecs, specialPackSpecs, frenzyConfig, sliceConfig }) {
    const runtimePills = this.buildPillSpecs(pillSpecs);
    const runtimePacks = this.buildPackSpecs(specialPackSpecs);
    const runtimeFrenzy = this.buildFrenzyConfig(frenzyConfig, runtimePacks);
    const runtimeSlice = this.buildSliceConfig(sliceConfig);
    return {
      pillSpecs: runtimePills,
      specialPackSpecs: runtimePacks,
      frenzyConfig: runtimeFrenzy,
      sliceConfig: runtimeSlice,
      spawnDefaults: this.getSpawnDefaults()
    };
  }

  buildPillSpecs(fallbackPills = []) {
    const defs = this.definitions.filter((def) => def.kind === "pill" && def.spawn);
    const manifestPills = defs.map((def) => ({
      type: def.gameplayType,
      min: Number.isFinite(def.spawn?.min) ? def.spawn.min : 22,
      max: Number.isFinite(def.spawn?.max) ? def.spawn.max : 36,
      weight: Number.isFinite(def.spawn?.weight) ? def.spawn.weight : Number.isFinite(def.weight) ? def.weight : 1
    }));

    const unique = uniqueBy(manifestPills, (spec) => spec.type);
    return unique.length ? unique : cloneObject(fallbackPills);
  }

  buildPackSpecs(fallbackPacks = []) {
    const defs = this.definitions.filter((def) => def.kind === "specialPack" && def.spawn);
    const manifestPacks = defs.map((def) => ({
      type: def.gameplayType,
      min: Number.isFinite(def.spawn?.min) ? def.spawn.min : 36,
      max: Number.isFinite(def.spawn?.max) ? def.spawn.max : 50,
      weight: Number.isFinite(def.spawn?.weight) ? Number(def.spawn.weight) : Number.isFinite(def.weight) ? Number(def.weight) : 1
    }));
    const unique = uniqueBy(manifestPacks, (spec) => spec.type);
    return unique.length ? unique : cloneObject(fallbackPacks);
  }

  buildFrenzyConfig(fallbackFrenzy = {}, runtimePacks = []) {
    const rushProfiles = this.manifest?.rushProfiles;
    if (!rushProfiles || typeof rushProfiles !== "object") {
      return cloneObject(fallbackFrenzy);
    }

    const out = {};
    for (const pack of runtimePacks) {
      const packType = pack.type;
      const rushKey = this.getPackRushKey(packType);
      const raw = rushProfiles[rushKey];
      if (!raw || typeof raw !== "object") {
        if (fallbackFrenzy[packType]) out[packType] = cloneObject(fallbackFrenzy[packType]);
        continue;
      }

      const allowedPillsRaw = normalizeArray(raw.allowedPills);
      const spawnPool = allowedPillsRaw.length
        ? allowedPillsRaw
            .map((entry) => {
              if (entry && typeof entry === "object") {
                const type = String(entry.type || "").trim();
                if (!type) return null;
                const weight = Number.isFinite(entry.weight) ? Number(entry.weight) : 14;
                return { type, weight };
              }
              const type = String(entry || "").trim();
              if (!type) return null;
              return { type, weight: 14 };
            })
            .filter(Boolean)
        : cloneObject(fallbackFrenzy[packType]?.spawnPool || []);

      out[packType] = {
        label: String(raw.label || fallbackFrenzy[packType]?.label || "RUSH"),
        tint: String(raw.tint || fallbackFrenzy[packType]?.tint || "#7ab7ff"),
        glow: String(raw.glow || fallbackFrenzy[packType]?.glow || "#85c1ff"),
        musicRoot: Number.isFinite(raw.musicRoot) ? raw.musicRoot : Number.isFinite(fallbackFrenzy[packType]?.musicRoot) ? fallbackFrenzy[packType].musicRoot : 392,
        musicMode: String(raw.musicMode || "intense"),
        spawnPool: spawnPool.length ? spawnPool : cloneObject(fallbackFrenzy[packType]?.spawnPool || []),
        duration: Array.isArray(raw.duration) ? raw.duration.slice(0, 2) : null,
        spawnRate: Array.isArray(raw.spawnRate) ? raw.spawnRate.slice(0, 2) : null,
        batch: Array.isArray(raw.batch) ? raw.batch.slice(0, 2) : null,
        softCap: Number.isFinite(raw.softCap) ? Number(raw.softCap) : Number.isFinite(fallbackFrenzy[packType]?.softCap) ? Number(fallbackFrenzy[packType].softCap) : null,
        hazardsDisabled: raw.hazardsDisabled !== false
      };
    }

    if (!Object.keys(out).length) return cloneObject(fallbackFrenzy);

    for (const [key, profile] of Object.entries(fallbackFrenzy)) {
      if (!out[key]) out[key] = cloneObject(profile);
    }

    return out;
  }

  buildSliceConfig(fallbackSliceConfig = {}) {
    const out = cloneObject(fallbackSliceConfig);
    for (const def of this.definitions) {
      const profile = String(def.sliceProfile || inferSliceProfile(def.gameplayType));
      const preset = SLICE_PRESETS[profile] || SLICE_PRESETS.default;
      out[def.gameplayType] = {
        ...(out[def.gameplayType] || out.capsule || SLICE_PRESETS.default),
        ...preset,
        ...(def.slice || {})
      };
    }
    return out;
  }

  getShapeMetrics(type, size) {
    const def = this.getDefinitionByType(type);
    const profile = String(def?.sliceProfile || inferSliceProfile(type));
    const preset = SHAPE_SIZE_FALLBACK[profile] || SHAPE_SIZE_FALLBACK.default;
    const scale = def?.scale || null;

    const wFactor = Number.isFinite(scale?.w) ? scale.w : preset.w;
    const hFactor = Number.isFinite(scale?.h) ? scale.h : preset.h;

    const width = size * wFactor;
    const height = size * hFactor;
    return { profile, width, height };
  }

  getImagePlacement(def, image, boxWidth, boxHeight) {
    const fitRaw = String(def?.fit || "contain").toLowerCase();
    const useTrim = fitRaw.includes("trim");
    const fit = fitRaw.startsWith("cover") ? "cover" : "contain";

    const crop = useTrim
      ? image?.contentRect || { x: 0, y: 0, w: Number(image?.width) || 0, h: Number(image?.height) || 0 }
      : { x: 0, y: 0, w: Number(image?.width) || 0, h: Number(image?.height) || 0 };
    const iw = Number(crop.w) || 0;
    const ih = Number(crop.h) || 0;
    const ix = Number(crop.x) || 0;
    const iy = Number(crop.y) || 0;

    const fallback = {
      sx: ix,
      sy: iy,
      sw: Math.max(1, iw),
      sh: Math.max(1, ih),
      dx: -boxWidth / 2,
      dy: -boxHeight / 2,
      dw: boxWidth,
      dh: boxHeight
    };
    if (iw <= 0 || ih <= 0 || boxWidth <= 0 || boxHeight <= 0) return fallback;

    if (fit === "contain") {
      const scale = Math.min(boxWidth / iw, boxHeight / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      return {
        sx: ix,
        sy: iy,
        sw: iw,
        sh: ih,
        dx: -dw / 2,
        dy: -dh / 2,
        dw,
        dh
      };
    }

    const scale = Math.max(boxWidth / iw, boxHeight / ih);
    const sw = Math.max(1, boxWidth / scale);
    const sh = Math.max(1, boxHeight / scale);
    const sx = ix + Math.max(0, (iw - sw) * 0.5);
    const sy = iy + Math.max(0, (ih - sh) * 0.5);
    return {
      sx,
      sy,
      sw,
      sh,
      dx: -boxWidth / 2,
      dy: -boxHeight / 2,
      dw: boxWidth,
      dh: boxHeight
    };
  }

  getShadowSpec(obj) {
    const def = this.getDefinitionByType(obj?.type);
    if (!def) return null;
    const shadow = def.shadow || this.manifest?.meta?.defaultShadow;
    if (!shadow) return null;

    const size = Number.isFinite(obj?.size) ? obj.size : 30;
    return {
      rx: size * (Number.isFinite(shadow.rx) ? shadow.rx : 0.62),
      ry: size * (Number.isFinite(shadow.ry) ? shadow.ry : 0.23),
      yOffset: size * (Number.isFinite(shadow.y) ? shadow.y : 0.62),
      alpha: Number.isFinite(shadow.alpha) ? shadow.alpha : 0.34
    };
  }

  drawObject(ctx, obj) {
    const image = this.getImageRecordByType(obj?.type);
    if (!image?.ready) return false;
    const def = this.getDefinitionByType(obj?.type);

    const { width, height } = this.getShapeMetrics(obj.type, obj.size);
    ctx.save();
    ctx.translate(obj.x, obj.y);
    ctx.rotate(obj.angle || 0);
    const isPillSprite = (obj?.kind === "pill" || def?.kind === "pill") && obj?.kind !== "specialPack";
    const isSyringeSprite = obj?.type === "syringe" || obj?.type === "insulinSyringe";
    const isVirusSprite = obj?.type === "virus" || obj?.kind === "virus";
    if (isPillSprite) {
      const manifestAlpha = Number.isFinite(def?.shadow?.alpha) ? def.shadow.alpha : 0.34;
      const shadowAlpha = Math.max(0.16, Math.min(0.42, manifestAlpha));
      const shadowBlur = Math.max(5, Math.min(16, obj.size * 0.26));
      const shadowOffsetY = Math.max(2, Math.min(8, obj.size * 0.11));
      ctx.shadowColor = `rgba(8, 20, 33, ${shadowAlpha})`;
      ctx.shadowBlur = shadowBlur;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = shadowOffsetY;
    }
    if (isSyringeSprite) {
      ctx.shadowColor = "rgba(6, 20, 34, 0.42)";
      ctx.shadowBlur = Math.max(8, Math.min(20, obj.size * 0.32));
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.max(3, Math.min(9, obj.size * 0.15));
    }
    if (isVirusSprite) {
      const manifestAlpha = Number.isFinite(def?.shadow?.alpha) ? def.shadow.alpha : 0.34;
      const shadowAlpha = Math.max(0.2, Math.min(0.46, manifestAlpha + 0.04));
      ctx.shadowColor = `rgba(8, 20, 33, ${shadowAlpha})`;
      ctx.shadowBlur = Math.max(8, Math.min(22, obj.size * 0.34));
      ctx.shadowOffsetX = 0;
      // Keep the shadow behind the sprite, not as a lower "ground oval".
      ctx.shadowOffsetY = 0;
    }
    if (obj.kind === "specialPack") {
      const pulse = 0.5 + Math.sin((obj.glowSeed || 0) + performance.now() * 0.005) * 0.5;
      const tint = String(obj.packGlowTint || "#7ab7ff");
      const glowColor = String(obj.packGlowColor || tint);
      const strength = Math.max(0.6, Math.min(1.8, Number(obj.packGlowStrength) || 1));
      const auraR = Math.max(width, height) * (0.95 + pulse * 0.28) * strength;
      const aura = ctx.createRadialGradient(0, 0, 0, 0, 0, auraR);
      aura.addColorStop(0, colorWithAlpha(glowColor, 0.34 * strength));
      aura.addColorStop(0.5, colorWithAlpha(tint, 0.2 * strength));
      aura.addColorStop(1, colorWithAlpha(glowColor, 0));
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(0, 0, auraR, 0, Math.PI * 2);
      ctx.fill();

      const glow = (9 + pulse * 7) * strength;
      ctx.shadowColor = colorWithAlpha(glowColor, 0.75);
      ctx.shadowBlur = glow;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }

    const source = image.bitmap || image.img;
    if (!source) {
      ctx.restore();
      return false;
    }
    const p = this.getImagePlacement(def, image, width, height);
    ctx.drawImage(source, p.sx, p.sy, p.sw, p.sh, p.dx, p.dy, p.dw, p.dh);
    ctx.restore();
    return true;
  }

  drawTypeAtOrigin(ctx, type, size) {
    const image = this.getImageRecordByType(type);
    if (!image?.ready) return false;
    const def = this.getDefinitionByType(type);
    const source = image.bitmap || image.img;
    if (!source) return false;
    const { width, height } = this.getShapeMetrics(type, size);
    const p = this.getImagePlacement(def, image, width, height);
    ctx.drawImage(source, p.sx, p.sy, p.sw, p.sh, p.dx, p.dy, p.dw, p.dh);
    return true;
  }

  traceShapePath(ctx, type, size) {
    const { profile, width, height } = this.getShapeMetrics(type, size);

    if (profile === "capsule" || profile === "caplet") {
      const r = Math.min(width, height) * 0.5;
      ctx.beginPath();
      ctx.roundRect(-width / 2, -height / 2, width, height, r);
      return true;
    }

    if (profile === "tablet" || profile === "softgel" || profile === "round") {
      ctx.beginPath();
      ctx.ellipse(0, 0, width / 2, height / 2, 0, 0, Math.PI * 2);
      return true;
    }

    if (profile === "pack") {
      ctx.beginPath();
      ctx.roundRect(-width / 2, -height / 2, width, height, Math.max(8, size * 0.24));
      return true;
    }

    if (profile === "syringe") {
      ctx.beginPath();
      ctx.roundRect(-width / 2, -height / 2, width, height, Math.max(4, size * 0.19));
      return true;
    }

    ctx.beginPath();
    ctx.roundRect(-width / 2, -height / 2, width, height, Math.max(4, size * 0.2));
    return true;
  }
}
