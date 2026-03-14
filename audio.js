function pickSupportedFile(files) {
  if (!Array.isArray(files) || !files.length || typeof Audio === "undefined") return "";
  const probe = new Audio();
  for (const src of files) {
    const path = String(src || "");
    if (!path) continue;
    const lower = path.toLowerCase();
    const mime = lower.endsWith(".ogg")
      ? "audio/ogg"
      : lower.endsWith(".mp3")
      ? "audio/mpeg"
      : lower.endsWith(".wav")
      ? "audio/wav"
      : lower.endsWith(".m4a")
      ? "audio/mp4"
      : "";
    if (!mime || probe.canPlayType(mime)) return path;
  }
  return String(files[0] || "");
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.musicNodes = [];
    this.frenzyNodes = [];
    this.unlocked = false;

    this.manifestAudio = null;
    this.musicCrossfadeMs = 0.45;
    this.musicChannels = {
      base: null,
      intense: null
    };
    this.musicMode = "base";
    this.musicPlaybackRate = 1;
    this.musicPreloadPromises = new Map();
    this.voiceDuckFactor = 1;
    this.musicLoopGapMinMs = 5000;
    this.musicLoopGapMaxMs = 5000;
    this.musicLoopRestartTimer = 0;
    this.musicLoopToken = 0;
    this.musicHealthTimer = 0;
    this.wantsMusic = false;

    this.bossVoiceBuffers = new Map();
    this.bossVoiceLoading = new Map();
    this.bossVoiceRaw = new Map();
    this.bossVoicePreloadPromises = new Map();
    this.bossVoiceHtmlWarmSet = new Set();
    this.bossVoiceSource = null;
    this.bossVoiceFallback = null;
    this.bossVoicePlayToken = 0;
    this.voiceDuckingWatchTimer = 0;

    this.sfxPlayers = new Map();
    this.sfxBuffers = new Map();
    this.sfxLoading = new Map();
  }

  resolveCueUrl(cue) {
    if (!cue || typeof cue !== "object") return "";
    return pickSupportedFile(cue.files);
  }

  async preloadManifestAudio({ timeoutMs = 15000 } = {}) {
    if (!this.manifestAudio) return;
    const cues = [this.manifestAudio.music_base, this.manifestAudio.music_intense].filter(Boolean);
    const urls = [...new Set(cues.map((cue) => this.resolveCueUrl(cue)).filter(Boolean))];
    if (!urls.length) return;

    const runFetch = async (url) => {
      if (this.musicPreloadPromises.has(url)) return this.musicPreloadPromises.get(url);
      const pending = (async () => {
        const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        let timer = 0;
        try {
          if (controller) {
            timer = window.setTimeout(() => controller.abort(), timeoutMs);
          }
          const response = await fetch(url, {
            cache: "force-cache",
            signal: controller?.signal
          });
          if (!response.ok) return false;
          // Force body read so the download is completed before gameplay.
          await response.arrayBuffer();
          return true;
        } catch (_) {
          return false;
        } finally {
          if (timer) clearTimeout(timer);
        }
      })();
      this.musicPreloadPromises.set(url, pending);
      return pending;
    };

    await Promise.all(urls.map((url) => runFetch(url)));
  }

  configureManifestAudio(audioManifest) {
    this.manifestAudio = audioManifest && typeof audioManifest === "object" ? audioManifest : null;
    if (!this.ctx) return;
    this.setupManifestMusicChannels();
  }

  async unlock() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    this.primeAudioHardware();
    this.setupManifestMusicChannels();
    const wasUnlocked = this.unlocked;
    this.unlocked = true;

    if (!wasUnlocked) {
      this.startVoiceDuckingWatchdog();
      this.startMusic();
      this.preloadManifestSfx();
      this.ensureMusicAliveSoon();
      return;
    }

    // On repeated unlock calls (pointerdown), never force a mode reset.
    // If channels are already started, keep the current mode/gains as-is.
    this.applyMusicMode(this.musicMode, 0.08);
    this.ensureMusicAliveSoon();
  }

  primeAudioHardware() {
    if (!this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      osc.frequency.setValueAtTime(220, now);
      osc.connect(gain).connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.015);
    } catch (_) {
      // Best-effort unlock primer.
    }
  }

  isAnyManifestMusicPlaying() {
    const channels = [this.musicChannels.base, this.musicChannels.intense];
    for (const ch of channels) {
      if (!ch?.ready || !ch.el) continue;
      if (!ch.el.paused && !ch.el.ended) return true;
    }
    return false;
  }

  ensureMusicAliveSoon() {
    window.setTimeout(() => this.ensureMusicAlive(), 120);
    window.setTimeout(() => this.ensureMusicAlive(), 520);
  }

  async ensureMusicAlive() {
    if (!this.ctx || !this.unlocked || !this.wantsMusic) return;
    try {
      if (this.ctx.state === "suspended") {
        await this.ctx.resume();
      }
    } catch (_) {}
    if (this.startManifestMusicIfNeeded()) {
      this.applyMusicMode(this.musicMode, 0.08);
      return;
    }
    if (this.musicChannels.base?.ready || this.musicChannels.intense?.ready) {
      if (!this.isAnyManifestMusicPlaying()) {
        this.restartManifestLoopChannels();
      }
      return;
    }
    if (!this.musicNodes.length) this.startMusic();
  }

  startMusicHealthMonitor() {
    if (this.musicHealthTimer) return;
    this.musicHealthTimer = window.setInterval(() => {
      this.ensureMusicAlive();
    }, 1800);
  }

  stopMusicHealthMonitor() {
    if (!this.musicHealthTimer) return;
    clearInterval(this.musicHealthTimer);
    this.musicHealthTimer = 0;
  }

  isBossVoiceActuallyPlaying() {
    const webAudioActive = Boolean(this.bossVoiceSource);
    const htmlActive = Boolean(this.bossVoiceFallback && !this.bossVoiceFallback.paused && !this.bossVoiceFallback.ended);
    return webAudioActive || htmlActive;
  }

  startVoiceDuckingWatchdog() {
    if (this.voiceDuckingWatchTimer) return;
    this.voiceDuckingWatchTimer = window.setInterval(() => {
      if (!this.unlocked) return;
      if (this.voiceDuckFactor >= 0.999) return;
      if (this.isBossVoiceActuallyPlaying()) return;
      this.setBossVoiceDucking(false, 0.08);
    }, 180);
  }

  stopVoiceDuckingWatchdog() {
    if (!this.voiceDuckingWatchTimer) return;
    clearInterval(this.voiceDuckingWatchTimer);
    this.voiceDuckingWatchTimer = 0;
  }

  preloadManifestSfx() {
    if (!this.manifestAudio) return;
    const skip = new Set(["music_base", "music_intense"]);
    for (const [key, cue] of Object.entries(this.manifestAudio)) {
      if (skip.has(key)) continue;
      if (!cue || typeof cue !== "object") continue;
      const src = pickSupportedFile(cue.files);
      if (!src) continue;
      this.ensureSfxLoaded(src).catch(() => {});
    }
  }

  async preloadBossVoices(list, { timeoutMs = 12000 } = {}) {
    const sources = [...new Set((Array.isArray(list) ? list : []).map((v) => String(v || "").trim()).filter(Boolean))];
    if (!sources.length) return;
    await Promise.all(
      sources.map((src) => {
        if (this.bossVoicePreloadPromises.has(src)) return this.bossVoicePreloadPromises.get(src);
        const pending = (async () => {
          let data = this.bossVoiceRaw.get(src) || null;
          if (!data) {
            const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
            let timer = 0;
            try {
              if (controller) {
                timer = window.setTimeout(() => controller.abort(), timeoutMs);
              }
              const response = await fetch(src, { cache: "force-cache", signal: controller?.signal });
              if (response.ok) {
                data = await response.arrayBuffer();
                this.bossVoiceRaw.set(src, data);
              }
            } catch (_) {
              // Continue with best-effort preload.
            } finally {
              if (timer) clearTimeout(timer);
            }
          }

          if (typeof Audio !== "undefined" && !this.bossVoiceHtmlWarmSet.has(src)) {
            try {
              const warm = new Audio(src);
              warm.preload = "auto";
              warm.load();
              this.bossVoiceHtmlWarmSet.add(src);
            } catch (_) {
              // Ignore HTMLAudio warmup failures.
            }
          }

          if (!this.ctx) return;
          await this.ensureBossVoiceLoaded(src);
        })().finally(() => {
          this.bossVoicePreloadPromises.delete(src);
        });

        this.bossVoicePreloadPromises.set(src, pending);
        return pending;
      })
    );
  }

  setupManifestMusicChannels() {
    if (!this.ctx || !this.manifestAudio) return;
    this.ensureMusicChannel("base", this.manifestAudio.music_base);
    this.ensureMusicChannel("intense", this.manifestAudio.music_intense);
  }

  ensureMusicChannel(key, cue) {
    if (!this.ctx || !cue || typeof cue !== "object") return;
    const existing = this.musicChannels[key];
    if (existing?.configured) return;
    const src = pickSupportedFile(cue.files);
    if (!src || typeof Audio === "undefined") {
      this.musicChannels[key] = { configured: true, ready: false, cue, src: "" };
      return;
    }

    try {
      const el = new Audio();
      el.src = src;
      el.loop = false;
      el.preload = "auto";
      el.crossOrigin = "anonymous";
      el.playsInline = true;
      el.volume = 1;
      const gain = this.ctx.createGain();
      gain.gain.value = key === "base" ? 0.001 : 0.0001;
      const source = this.ctx.createMediaElementSource(el);
      source.connect(gain).connect(this.ctx.destination);
      const channel = {
        configured: true,
        ready: true,
        cue,
        src,
        el,
        gain,
        source,
        started: false,
        loopEnabled: cue.loop !== false,
        targetVolume: clamp(Number(cue.volume) || 0.6, 0, 1)
      };
      el.onended = () => {
        channel.started = false;
        this.scheduleManifestLoopRestart();
      };
      this.musicChannels[key] = channel;
      this.applyPlaybackRateToChannel(channel, this.musicPlaybackRate);
    } catch (_) {
      this.musicChannels[key] = { configured: true, ready: false, cue, src };
    }
  }

  randomMusicLoopGapMs() {
    const min = Math.max(0, Math.floor(this.musicLoopGapMinMs));
    const max = Math.max(min, Math.floor(this.musicLoopGapMaxMs));
    if (max === min) return min;
    return min + Math.floor(Math.random() * (max - min + 1));
  }

  clearManifestLoopRestartTimer() {
    if (!this.musicLoopRestartTimer) return;
    clearTimeout(this.musicLoopRestartTimer);
    this.musicLoopRestartTimer = 0;
  }

  scheduleManifestLoopRestart() {
    const channels = [this.musicChannels.base, this.musicChannels.intense].filter((ch) => ch?.ready);
    if (!channels.length) return;
    if (!channels.some((ch) => ch.loopEnabled !== false)) return;
    if (this.musicLoopRestartTimer) return;

    const token = this.musicLoopToken;
    const delay = this.randomMusicLoopGapMs();
    this.musicLoopRestartTimer = window.setTimeout(() => {
      this.musicLoopRestartTimer = 0;
      if (token !== this.musicLoopToken) return;
      this.restartManifestLoopChannels();
    }, delay);
  }

  restartManifestLoopChannels() {
    const channels = [this.musicChannels.base, this.musicChannels.intense].filter((ch) => ch?.ready);
    if (!channels.length) return;

    const restarted = [];
    for (const ch of channels) {
      if (ch.loopEnabled === false) continue;
      try {
        ch.el.currentTime = 0;
      } catch (_) {}
      try {
        ch.started = true;
        const key = ch === this.musicChannels.base ? "base" : ch === this.musicChannels.intense ? "intense" : "";
        if (key) restarted.push(key);
        const attempt = ch.el.play();
        if (attempt && typeof attempt.catch === "function") {
          attempt.catch(() => {
            ch.started = false;
          });
        }
      } catch (_) {
        ch.started = false;
      }
    }
    if (!restarted.length) return;
    const onlyBase = restarted.length === 1 && restarted[0] === "base";
    const onlyIntense = restarted.length === 1 && restarted[0] === "intense";
    const nextMode = onlyBase ? "base" : onlyIntense ? "intense" : this.musicMode;
    this.applyMusicMode(nextMode, 0.12);
  }

  applyPlaybackRateToChannel(channel, rate) {
    if (!channel?.ready || !channel.el) return;
    const nextRate = clamp(Number(rate) || 1, 0.6, 1.8);
    try {
      channel.el.defaultPlaybackRate = nextRate;
      channel.el.playbackRate = nextRate;
      if ("preservesPitch" in channel.el) channel.el.preservesPitch = false;
      if ("mozPreservesPitch" in channel.el) channel.el.mozPreservesPitch = false;
      if ("webkitPreservesPitch" in channel.el) channel.el.webkitPreservesPitch = false;
    } catch (_) {
      // Ignore unsupported playback-rate controls.
    }
  }

  startManifestMusicIfNeeded() {
    const channels = [this.musicChannels.base, this.musicChannels.intense].filter((ch) => ch?.ready);
    if (!channels.length) return false;
    this.clearManifestLoopRestartTimer();

    // Keep running loop stable on repeated calls (e.g. additional pointerdown unlocks).
    // Do not re-select base here when a channel is already playing.
    if (channels.some((ch) => ch.started)) {
      this.applyMusicMode(this.musicMode, 0.08);
      return true;
    }

    const startSingleChannel = (channel) => {
      if (!channel?.ready) return false;
      if (channel.started) return true;
      channel.started = true;
      try {
        const attempt = channel.el.play();
        if (attempt && typeof attempt.catch === "function") {
          attempt.catch(() => {
            channel.started = false;
          });
        }
        return true;
      } catch (_) {
        channel.started = false;
        return false;
      }
    };

    const base = this.musicChannels.base;
    const intense = this.musicChannels.intense;
    const startedBase = startSingleChannel(base);
    if (startedBase) {
      this.applyMusicMode("base", 0.04);
      return true;
    }
    const startedIntense = startSingleChannel(intense);
    if (startedIntense) {
      this.applyMusicMode("intense", 0.04);
      return true;
    }
    return false;
  }

  applyMusicMode(mode = "base", fadeSec = this.musicCrossfadeMs) {
    this.musicMode = mode === "intense" ? "intense" : "base";
    if (!this.ctx) return;

    const base = this.musicChannels.base;
    const intense = this.musicChannels.intense;
    if (!base?.ready && !intense?.ready) return;
    if (this.musicMode === "intense" && !intense?.ready && base?.ready) this.musicMode = "base";
    if (this.musicMode === "base" && !base?.ready && intense?.ready) this.musicMode = "intense";

    const now = this.ctx.currentTime;
    const ramp = clamp(Number(fadeSec) || this.musicCrossfadeMs, 0.08, 1.2);

    const setGain = (channel, target) => {
      if (!channel?.ready || !channel.gain) return;
      const g = channel.gain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(0.0001, g.value || 0.0001), now);
      g.linearRampToValueAtTime(Math.max(0.0001, target), now + ramp);
    };

    const baseTarget = this.musicMode === "base" ? (base?.targetVolume || 0.6) * this.voiceDuckFactor : 0.0001;
    const intenseTarget = this.musicMode === "intense" ? (intense?.targetVolume || 0.65) * this.voiceDuckFactor : 0.0001;

    setGain(base, baseTarget);
    setGain(intense, intenseTarget);
  }

  setBossVoiceDucking(active = false, fadeSec = 0.08) {
    const next = active ? 0.72 : 1;
    if (Math.abs(next - this.voiceDuckFactor) < 0.001) return;
    this.voiceDuckFactor = next;
    this.applyMusicMode(this.musicMode, fadeSec);
  }

  playManifestSfx(key) {
    if (!this.manifestAudio || typeof Audio === "undefined") return;
    const cue = this.manifestAudio[key];
    if (!cue || typeof cue !== "object") return;

    const src = pickSupportedFile(cue.files);
    if (!src) return;
    const volume = clamp(Number(cue.volume) || 0.9, 0, 1);

    if (this.ctx) {
      const cached = this.sfxBuffers.get(src);
      if (cached) {
        try {
          const source = this.ctx.createBufferSource();
          const gain = this.ctx.createGain();
          gain.gain.value = volume;
          source.buffer = cached;
          source.connect(gain).connect(this.ctx.destination);
          source.start(0);
          return;
        } catch (_) {
          // Fallback to HTMLAudio path below.
        }
      } else {
        this.ensureSfxLoaded(src).then((decoded) => {
          if (!decoded || !this.ctx || !this.unlocked) return;
          try {
            const source = this.ctx.createBufferSource();
            const gain = this.ctx.createGain();
            gain.gain.value = volume;
            source.buffer = decoded;
            source.connect(gain).connect(this.ctx.destination);
            source.start(0);
          } catch (_) {
            // Ignore and keep fallback path.
          }
        });
      }
    }

    let pool = this.sfxPlayers.get(key);
    if (!pool) {
      pool = [];
      this.sfxPlayers.set(key, pool);
    }

    let player = pool.find((p) => p.paused || p.ended);
    if (!player) {
      player = new Audio(src);
      player.preload = "auto";
      player.playsInline = true;
      pool.push(player);
    }

    player.src = src;
    player.volume = volume;
    player.currentTime = 0;
    const attempt = player.play();
    if (attempt && typeof attempt.catch === "function") attempt.catch(() => {});
  }

  async ensureSfxLoaded(src) {
    if (!this.ctx || !src) return null;
    if (this.sfxBuffers.has(src)) return this.sfxBuffers.get(src);
    if (this.sfxLoading.has(src)) return this.sfxLoading.get(src);

    const pending = (async () => {
      try {
        const response = await fetch(src, { cache: "force-cache" });
        if (!response.ok) return null;
        const data = await response.arrayBuffer();
        const decoded = await this.decodeAudioDataCompat(data);
        if (decoded) this.sfxBuffers.set(src, decoded);
        return decoded;
      } catch (_) {
        return null;
      } finally {
        this.sfxLoading.delete(src);
      }
    })();

    this.sfxLoading.set(src, pending);
    return pending;
  }

  async decodeAudioDataCompat(arrayBuffer) {
    if (!this.ctx) return null;
    try {
      return await this.ctx.decodeAudioData(arrayBuffer.slice(0));
    } catch (_) {
      return await new Promise((resolve, reject) => {
        this.ctx.decodeAudioData(
          arrayBuffer.slice(0),
          (buffer) => resolve(buffer),
          (err) => reject(err)
        );
      });
    }
  }

  async ensureBossVoiceLoaded(src) {
    if (!src) return null;
    if (this.bossVoiceBuffers.has(src)) return this.bossVoiceBuffers.get(src);
    if (this.bossVoiceLoading.has(src)) return this.bossVoiceLoading.get(src);

    const pending = (async () => {
      try {
        let data = this.bossVoiceRaw.get(src) || null;
        if (!data) {
          const response = await fetch(src, { cache: "force-cache" });
          if (!response.ok) return null;
          data = await response.arrayBuffer();
          this.bossVoiceRaw.set(src, data);
        }
        if (!this.ctx) return null;
        const decoded = await this.decodeAudioDataCompat(data);
        if (decoded) this.bossVoiceBuffers.set(src, decoded);
        return decoded;
      } catch (_) {
        return null;
      } finally {
        this.bossVoiceLoading.delete(src);
      }
    })();

    this.bossVoiceLoading.set(src, pending);
    return pending;
  }

  getBossVoiceDuration(src) {
    const key = String(src || "").trim();
    if (!key) return 0;
    const decoded = this.bossVoiceBuffers.get(key);
    if (decoded && Number.isFinite(decoded.duration) && decoded.duration > 0) {
      return decoded.duration;
    }

    // Trigger decode in the background when raw data is already preloaded.
    if (this.bossVoiceRaw.has(key) && this.ctx) {
      this.ensureBossVoiceLoaded(key).catch(() => {});
    }

    return 0;
  }

  makeTone({ type = "sine", freq = 440, duration = 0.1, gain = 0.12, slide = 1 }) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const amp = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(60, freq * slide), now + duration);
    amp.gain.setValueAtTime(0.0001, now);
    amp.gain.exponentialRampToValueAtTime(gain, now + 0.01);
    amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(amp).connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playSlice(intensity = 1) {
    this.playManifestSfx("sword");
  }

  playCombo(multiplier) {
    const base = Math.min(1100, 560 + multiplier * 70);
    this.makeTone({ type: "square", freq: base, duration: 0.09, gain: 0.07, slide: 1.18 });
  }

  playMiss() {
    this.playManifestSfx("lost_life");
  }

  playGameOver() {
    this.playManifestSfx("game_over");
  }

  playExplosion() {
    this.playManifestSfx("hazard_hit");
    this.makeTone({ type: "sawtooth", freq: 220, duration: 0.35, gain: 0.12, slide: 0.25 });
    this.makeTone({ type: "triangle", freq: 95, duration: 0.38, gain: 0.1, slide: 0.5 });
  }

  playCough() {
    // Prefer authored cough SFX; keep synth layer only when cue is missing.
    const cue = this.manifestAudio?.cough;
    if (cue && Array.isArray(cue.files) && cue.files.length) {
      this.playManifestSfx("cough");
      return;
    }
    this.makeTone({ type: "triangle", freq: 210, duration: 0.07, gain: 0.09, slide: 0.68 });
    this.makeTone({ type: "sawtooth", freq: 140, duration: 0.1, gain: 0.075, slide: 0.52 });
    setTimeout(() => {
      this.makeTone({ type: "triangle", freq: 170, duration: 0.08, gain: 0.08, slide: 0.62 });
      this.makeTone({ type: "sawtooth", freq: 118, duration: 0.11, gain: 0.06, slide: 0.45 });
    }, 70);
  }

  playBossHit(progress = 0) {
    const base = 360 + progress * 520;
    this.makeTone({ type: "triangle", freq: base, duration: 0.08, gain: 0.09, slide: 1.22 });
    this.makeTone({ type: "square", freq: base * 1.5, duration: 0.06, gain: 0.05, slide: 1.08 });
  }

  playBossDefeat() {
    this.playManifestSfx("boss_explode");
    this.playManifestSfx("boss_boom");
    this.makeTone({ type: "sawtooth", freq: 160, duration: 0.42, gain: 0.14, slide: 0.32 });
    this.makeTone({ type: "triangle", freq: 94, duration: 0.5, gain: 0.13, slide: 0.56 });
    this.makeTone({ type: "square", freq: 540, duration: 0.14, gain: 0.1, slide: 1.22 });

    const seq = [
      { t: 70, f: 680, d: 0.13, g: 0.08, s: 1.16, ty: "triangle" },
      { t: 150, f: 820, d: 0.14, g: 0.08, s: 1.17, ty: "triangle" },
      { t: 230, f: 980, d: 0.15, g: 0.075, s: 1.2, ty: "sine" },
      { t: 320, f: 740, d: 0.18, g: 0.065, s: 1.15, ty: "square" },
      { t: 420, f: 1080, d: 0.2, g: 0.06, s: 1.22, ty: "triangle" }
    ];

    seq.forEach((s) => {
      setTimeout(() => {
        this.makeTone({ type: s.ty, freq: s.f, duration: s.d, gain: s.g, slide: s.s });
      }, s.t);
    });
  }

  playBossVoice(src) {
    if (!src) return;
    this.playManifestSfx("boss_spawn");
    this.stopBossVoice();
    this.bossVoicePlayToken += 1;
    const token = this.bossVoicePlayToken;
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }

    const tryPlayDecoded = (decoded) => {
      if (!this.ctx || !decoded) return false;
      try {
        const source = this.ctx.createBufferSource();
        const gain = this.ctx.createGain();
        gain.gain.value = 1.1;
        source.buffer = decoded;
        source.connect(gain).connect(this.ctx.destination);
        source.onended = () => {
          if (this.bossVoiceSource === source) this.bossVoiceSource = null;
          this.setBossVoiceDucking(false, 0.05);
        };
        source.start(0);
        this.bossVoiceSource = source;
        this.setBossVoiceDucking(true);
        return true;
      } catch (_) {
        return false;
      }
    };

    let htmlFallbackStarted = false;
    const tryHtmlFallback = () => {
      if (htmlFallbackStarted || typeof Audio === "undefined") return;
      htmlFallbackStarted = true;
      try {
        const el = new Audio(src);
        this.bossVoiceFallback = el;
        el.preload = "auto";
        el.volume = 1;
        el.playsInline = true;
        el.onended = () => {
          if (this.bossVoiceFallback === el) this.bossVoiceFallback = null;
          this.setBossVoiceDucking(false, 0.05);
        };
        el.onerror = () => {
          if (this.bossVoiceFallback === el) this.bossVoiceFallback = null;
          this.setBossVoiceDucking(false, 0.05);
        };
        const attempt = el.play();
        this.setBossVoiceDucking(true);
        if (attempt && typeof attempt.catch === "function") {
          attempt.catch(() => {
            if (this.bossVoiceFallback === el) this.bossVoiceFallback = null;
            this.setBossVoiceDucking(false, 0.05);
          });
        }
      } catch (_) {
        this.setBossVoiceDucking(false, 0.05);
      }
    };

    const buffer = this.bossVoiceBuffers.get(src);
    if (tryPlayDecoded(buffer)) return;

    this.ensureBossVoiceLoaded(src)
      .then((decoded) => {
        if (token !== this.bossVoicePlayToken) return;
        if (tryPlayDecoded(decoded)) return;
        tryHtmlFallback();
      })
      .catch(() => {
        if (token !== this.bossVoicePlayToken) return;
        tryHtmlFallback();
      });

    if (!this.ctx) {
      tryHtmlFallback();
      return;
    }

    // Safety fallback for Safari decode edge-cases.
    setTimeout(() => {
      if (token !== this.bossVoicePlayToken) return;
      if (this.bossVoiceSource) return;
      if (this.bossVoiceFallback && !this.bossVoiceFallback.paused) return;
      tryHtmlFallback();
    }, 220);
  }

  stopBossVoice() {
    this.bossVoicePlayToken += 1;
    if (this.bossVoiceSource) {
      try {
        this.bossVoiceSource.stop();
      } catch (_) {}
      this.bossVoiceSource = null;
    }
    this.setBossVoiceDucking(false, 0.05);
    if (!this.bossVoiceFallback) return;
    try {
      this.bossVoiceFallback.onended = null;
      this.bossVoiceFallback.onerror = null;
      this.bossVoiceFallback.pause();
      this.bossVoiceFallback.currentTime = 0;
    } catch (_) {
      // Ignore media state errors on unsupported platforms.
    } finally {
      this.bossVoiceFallback = null;
    }
  }

  playSpecialPack() {
    this.playManifestSfx("pack_hit");
    this.makeTone({ type: "triangle", freq: 720, duration: 0.1, gain: 0.095, slide: 1.22 });
    this.makeTone({ type: "sine", freq: 510, duration: 0.14, gain: 0.08, slide: 1.34 });
    this.makeTone({ type: "square", freq: 980, duration: 0.09, gain: 0.055, slide: 1.17 });
  }

  playSpecialHit() {
    this.playManifestSfx("special_hit");
  }

  playUiTap() {
    this.playManifestSfx("ui_tap");
    this.makeTone({ type: "triangle", freq: 820, duration: 0.045, gain: 0.045, slide: 1.08 });
    this.makeTone({ type: "sine", freq: 1080, duration: 0.035, gain: 0.03, slide: 1.06 });
  }

  playGlassShatter() {
    this.playManifestSfx("glass");
    this.makeTone({ type: "triangle", freq: 1240, duration: 0.06, gain: 0.07, slide: 1.34 });
    this.makeTone({ type: "square", freq: 1680, duration: 0.045, gain: 0.045, slide: 1.28 });
    setTimeout(() => {
      this.makeTone({ type: "triangle", freq: 980, duration: 0.06, gain: 0.05, slide: 1.24 });
      this.makeTone({ type: "square", freq: 1420, duration: 0.05, gain: 0.035, slide: 1.2 });
    }, 32);
    setTimeout(() => {
      this.makeTone({ type: "sine", freq: 760, duration: 0.08, gain: 0.03, slide: 0.82 });
    }, 64);
  }

  startMusic() {
    if (!this.ctx) return;
    this.wantsMusic = true;
    this.startMusicHealthMonitor();
    const manifestMusicStarted = this.startManifestMusicIfNeeded();
    if (manifestMusicStarted) {
      this.applyMusicMode("base", 0.2);
      return;
    }

    if (this.musicNodes.length) return;
    const tempoMs = 640;
    const notes = [220, 262, 330, 392, 330, 262, 247, 294];
    let step = 0;

    const tick = () => {
      if (!this.ctx) return;
      const freq = notes[step % notes.length];
      this.makeTone({ type: "triangle", freq, duration: 0.22, gain: 0.024, slide: 1.03 });
      this.makeTone({ type: "sine", freq: freq / 2, duration: 0.26, gain: 0.02, slide: 0.99 });
      step += 1;
    };

    tick();
    const id = setInterval(tick, tempoMs);
    this.musicNodes.push(id);
  }

  startFrenzyMusic(root = 392, mode = "intense") {
    if (this.musicChannels.base?.ready || this.musicChannels.intense?.ready) return;

    if (!this.ctx || this.frenzyNodes.length) return;
    const notes = [root, root * 1.125, root * 1.333, root * 1.5, root * 1.333, root * 1.125];
    let step = 0;
    const tempoMs = 180;

    const tick = () => {
      if (!this.ctx) return;
      const f = notes[step % notes.length];
      this.makeTone({ type: "triangle", freq: f, duration: 0.09, gain: 0.045, slide: 1.05 });
      this.makeTone({ type: "sine", freq: f * 0.5, duration: 0.12, gain: 0.028, slide: 0.97 });
      if (step % 2 === 0) {
        this.makeTone({ type: "square", freq: f * 2, duration: 0.07, gain: 0.022, slide: 1.08 });
      }
      step += 1;
    };

    tick();
    const id = setInterval(tick, tempoMs);
    this.frenzyNodes.push(id);
  }

  stopFrenzyMusic() {
    if (this.musicChannels.base?.ready || this.musicChannels.intense?.ready) return;

    this.frenzyNodes.forEach((id) => clearInterval(id));
    this.frenzyNodes = [];
  }

  setHighlightMusic(active = false) {
    // Keep background music constant.
  }

  setMusicPlaybackRate(rate = 1) {
    const nextRate = clamp(Number(rate) || 1, 0.6, 1.8);
    if (Math.abs(nextRate - this.musicPlaybackRate) < 0.001) return;
    this.musicPlaybackRate = nextRate;
    this.applyPlaybackRateToChannel(this.musicChannels.base, nextRate);
    this.applyPlaybackRateToChannel(this.musicChannels.intense, nextRate);
  }

  setBossPitch(active = false) {
    // Pitch shifting disabled by design.
    this.setMusicPlaybackRate(1);
  }

  stopMusic() {
    this.wantsMusic = false;
    this.stopMusicHealthMonitor();
    this.stopBossVoice();
    this.stopFrenzyMusic();
    this.stopVoiceDuckingWatchdog();
    this.musicLoopToken += 1;
    this.clearManifestLoopRestartTimer();
    this.musicNodes.forEach((id) => clearInterval(id));
    this.musicNodes = [];

    for (const key of ["base", "intense"]) {
      const ch = this.musicChannels[key];
      if (!ch?.ready) continue;
      try {
        ch.el.pause();
        ch.el.currentTime = 0;
      } catch (_) {}
      try {
        ch.gain.gain.value = 0.0001;
      } catch (_) {}
      ch.started = false;
    }
  }
}
