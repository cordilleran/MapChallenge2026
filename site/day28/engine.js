// Day 28 · Superior Feeling: the sound engine.
// Four seats, so no more than four voices ever sound (spec, O1):
//   Bed     the deep-water drone, always; its shape changes with depth, the ice lid and distance inland (D)
//   Surface open-water strings, ice glass (two region notes crossfaded) or the snowpack pad, one morphing seat (R)
//   Motion  the breakup crackle on the lake, or the river on land (D; R,D)
//   Sky     the wind, its gusts from the day's gust-to-wind ratio, with falling snow or rain (R)
// 11-28 (D437): the wind is its own voice (darker, gusts from the data, fades to a floor on lift); the snowpack is
// tonal (a held D and A that drops an octave as the pack deepens); falling snow has three voices to pick from.
// Every voice has a level (D438) and a speaker mode lowers the noise layers.
// Every change is a setTargetAtTime toward the new value (Firefox refuses new events while a value curve runs,
// so no setValueCurveAtTime anywhere). Position-driven gains use a short time constant (O8).
"use strict";

const TC = 0.022;          // seconds: position-driven changes (about 70 ms to 95 %)
const TC_SLOW = 0.35;      // weather and rest changes
const TC_GLIDE = 0.6;      // while the days play: every change glides
const D1 = 36.708;         // D1 in Hz: the piece's drone fundamental (MIDI 26), kept for earbuds (D424)
// D major pentatonic from D4: regions by seed longitude, west to east (spec; chord changes only at v2)
export const PENTA = [62, 64, 66, 69, 71, 74, 76, 78, 81, 83, 86];
export const REGION_ORDER = ["Western Arm", "Apostle Islands shelf", "Thunder Bay", "Isle Royale shoals", "Black Bay",
  "Keweenaw Bay", "Nipigon Bay", "Central basin", "Eastern basin", "Michipicoten", "Whitefish Bay"];
const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
export const noteName = (m) => `${NAMES[m % 12]}${Math.floor(m / 12) - 1}`;
export const regionNote = (name) => PENTA[REGION_ORDER.indexOf(name)] ?? 74;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

export const VOICES = [   // the mixer (D438): key, label
  ["drone", "Drone (deep water)"], ["water", "Open water and ice"], ["snowpack", "Snowpack"],
  ["motion", "River and breakup crackle"], ["wind", "Wind"], ["precip", "Falling snow and rain"]];
export const SNOWFALL = { felt: "Felt: soft low taps on the scale", flurry: "Flurry: dark soft grains of air", hush: "Hush: a low swell that thickens as it falls" };
export const WINDS = { breath: "Breath: a dark band of air", whistle: "Whistle: air with a thin moving tone in the gusts" };

function noiseBuffer(ctx, seconds, kind) {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, last = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    if (kind === "pink") { b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.18; }
    else if (kind === "brown") { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
    else d[i] = w;
  }
  return buf;
}

export class Engine {
  constructor(opts = {}) {
    this.snowfallKind = SNOWFALL[opts.snowfall] ? opts.snowfall : "felt";
    this.windKind = WINDS[opts.wind] ? opts.wind : "breath";
    this.speaker = !!opts.speaker;
    this.levels = Object.fromEntries(VOICES.map(([k]) => [k, 1]));
    Object.assign(this.levels, opts.levels || {});
    this.ctx = null;
    this.on = false;
    this.glide = false;
    this.voiceLog = [];
    this.lastParamTime = 0;
    this.cueState = { note: null, voices: [] };
  }

  async start() {
    clearTimeout(this._sleep);
    if (!this.ctx) this._build();
    if (this.ctx.state !== "running") await this.ctx.resume();
    this.on = true;
    this._set(this.master.gain, 0.9, TC_SLOW);
  }

  stop() {
    if (!this.ctx) return;
    this.on = false;
    this._set(this.master.gain, 0, 0.15);
    // after the fade, suspend the context so a phone is not running silent oscillators (start() resumes it)
    clearTimeout(this._sleep);
    this._sleep = setTimeout(() => { if (!this.on && this.ctx.state === "running") this.ctx.suspend(); }, 800);
  }

  _set(param, v, tc = TC) {
    const t = this.ctx.currentTime;
    param.cancelScheduledValues(t);
    param.setTargetAtTime(v, t, this.glide ? Math.max(tc, TC_GLIDE) : tc);
  }

  _build() {
    const ctx = (this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" }));
    this.master = ctx.createGain(); this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.25;
    this.master.connect(comp).connect(ctx.destination);
    this.white = noiseBuffer(ctx, 4, "white");
    this.pink = noiseBuffer(ctx, 6, "pink");
    this.brown = noiseBuffer(ctx, 6, "brown");
    const loop = (buf) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.loopStart = Math.random(); s.start(0, Math.random() * buf.duration); return s; };
    // one level per voice, between the voice and its seat (D438)
    this.mix = Object.fromEntries(VOICES.map(([k]) => { const g = ctx.createGain(); g.gain.value = this.levels[k]; return [k, g]; }));

    // ---- Bed: six partials of D1, a detuned twin on partial 4 for the beat, lowpass by depth, a gentle ice lid
    this.bed = ctx.createGain(); this.bed.gain.value = 0.0;
    this.bedLP = ctx.createBiquadFilter(); this.bedLP.type = "lowpass"; this.bedLP.frequency.value = 400; this.bedLP.Q.value = 0.5;
    this.bedLid = ctx.createBiquadFilter(); this.bedLid.type = "peaking"; this.bedLid.frequency.value = 294; this.bedLid.Q.value = 1.2; this.bedLid.gain.value = 0;
    this.bedShelf = ctx.createBiquadFilter(); this.bedShelf.type = "lowshelf"; this.bedShelf.frequency.value = 90; this.bedShelf.gain.value = 0;
    // speaker mode lifts the fourth partial's region, since a phone speaker cannot play D1 (D424: fallback only)
    this.bedSpk = ctx.createBiquadFilter(); this.bedSpk.type = "peaking"; this.bedSpk.frequency.value = 150; this.bedSpk.Q.value = 0.8; this.bedSpk.gain.value = 0;
    [[1, 1.0], [2, 0.5], [3, 0.34], [4, 0.26], [6, 0.13], [8, 0.07]].forEach(([h, g]) => {
      const o = ctx.createOscillator(); o.frequency.value = D1 * h;
      const a = ctx.createGain(); a.gain.value = g * 0.16; o.connect(a).connect(this.bedLP); o.start();
    });
    this.beatOsc = ctx.createOscillator(); this.beatOsc.frequency.value = D1 * 4 + 0.2;
    const bg = ctx.createGain(); bg.gain.value = 0.26 * 0.16; this.beatOsc.connect(bg).connect(this.bedLP); this.beatOsc.start();
    this.bedLP.connect(this.bedShelf).connect(this.bedLid).connect(this.bedSpk).connect(this.bed).connect(this.mix.drone).connect(this.master);

    // ---- Surface: strings | glass (two notes) | snowpack, each with its own gain; one seat
    this.surface = ctx.createGain(); this.surface.gain.value = 0.0; this.surface.connect(this.master);
    this.mix.water.connect(this.surface); this.mix.snowpack.connect(this.surface);
    // strings: three detuned saws on D2, A2, D3 into a lowpass that opens as the water warms
    this.strings = ctx.createGain(); this.strings.gain.value = 0;
    this.strLP = ctx.createBiquadFilter(); this.strLP.type = "lowpass"; this.strLP.frequency.value = 500; this.strLP.Q.value = 0.7;
    [[38, -4], [45, 3], [50, -2], [50, 5]].forEach(([m, cents]) => {
      const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = mtof(m); o.detune.value = cents;
      const g = ctx.createGain(); g.gain.value = 0.045; o.connect(g).connect(this.strLP); o.start();
    });
    this.strLP.connect(this.strings).connect(this.mix.water);
    // glass: per note a sine, its detuned twin (the beat widens with shear and the ice edge) and a soft bell partial
    this.glass = [0, 1].map(() => {
      const g = ctx.createGain(); g.gain.value = 0;
      const o1 = ctx.createOscillator(), o2 = ctx.createOscillator(), o3 = ctx.createOscillator();
      o1.frequency.value = o2.frequency.value = 587; o3.frequency.value = 587 * 2.76;
      const a1 = ctx.createGain(), a2 = ctx.createGain(), a3 = ctx.createGain();
      a1.gain.value = 0.11; a2.gain.value = 0.09; a3.gain.value = 0.012;
      const trem = ctx.createOscillator(); trem.frequency.value = 0.23 + Math.random() * 0.1;
      const tremG = ctx.createGain(); tremG.gain.value = 0.25;
      const body = ctx.createGain(); body.gain.value = 0.75; trem.connect(tremG).connect(body.gain); trem.start();
      o1.connect(a1).connect(body); o2.connect(a2).connect(body); o3.connect(a3).connect(body);
      [o1, o2, o3].forEach((o) => o.start());
      body.connect(g).connect(this.mix.water);
      return { g, o1, o2, o3, note: 0 };
    });
    // snowpack (D437): a held D and A, two octaves crossfaded by the depth of the pack, through a soft lowpass,
    // breathing slowly; a melting pack breathes a little deeper
    this.snow = ctx.createGain(); this.snow.gain.value = 0; this.snow.connect(this.mix.snowpack);
    this.snowLP = ctx.createBiquadFilter(); this.snowLP.type = "lowpass"; this.snowLP.frequency.value = 650; this.snowLP.Q.value = 0.4;
    this.snowSwell = ctx.createGain(); this.snowSwell.gain.value = 0.75;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.11; this.snowLfoG = ctx.createGain(); this.snowLfoG.gain.value = 0.18;
    lfo.connect(this.snowLfoG).connect(this.snowSwell.gain); lfo.start();
    this.snowHi = ctx.createGain(); this.snowLo = ctx.createGain(); this.snowHi.gain.value = 1; this.snowLo.gain.value = 0;
    [[50, this.snowHi, 0], [57, this.snowHi, 4], [38, this.snowLo, -3], [45, this.snowLo, 2]].forEach(([m, dest, cents]) => {
      const o = ctx.createOscillator(); o.type = "triangle"; o.frequency.value = mtof(m); o.detune.value = cents;
      const g = ctx.createGain(); g.gain.value = 0.06; o.connect(g).connect(dest); o.start();
    });
    this.snowHi.connect(this.snowLP); this.snowLo.connect(this.snowLP);
    this.snowLP.connect(this.snowSwell).connect(this.snow);

    // ---- Motion: river (pink noise through a moving bandpass, its level wobbling) and the crackle bus
    this.motion = ctx.createGain(); this.motion.gain.value = 0; this.motion.connect(this.master);
    this.mix.motion.connect(this.motion);
    this.river = ctx.createGain(); this.river.gain.value = 0;
    this.riverBP = ctx.createBiquadFilter(); this.riverBP.type = "bandpass"; this.riverBP.frequency.value = 700; this.riverBP.Q.value = 0.8;
    this.riverLP = ctx.createBiquadFilter(); this.riverLP.type = "lowpass"; this.riverLP.frequency.value = 3000;
    const wob = ctx.createBufferSource(); wob.buffer = this.brown; wob.loop = true; wob.playbackRate.value = 0.02;
    const wobG = ctx.createGain(); wobG.gain.value = 0.35; const rbody = ctx.createGain(); rbody.gain.value = 0.8;
    wob.connect(wobG).connect(rbody.gain); wob.start();
    loop(this.pink).connect(this.riverBP).connect(this.riverLP).connect(rbody).connect(this.river).connect(this.mix.motion);
    this.crackBus = ctx.createGain(); this.crackBus.gain.value = 0; this.crackBus.connect(this.mix.motion);
    this.crackRate = 0;

    // ---- Sky (D437): wind as a dark pink-noise band; gusts are swells scheduled at a rate and depth set by the
    // day's gust-to-wind ratio; the whistle adds a narrow resonance that rises in the gusts
    this.sky = ctx.createGain(); this.sky.gain.value = 0; this.sky.connect(this.master);
    this.mix.wind.connect(this.sky); this.mix.precip.connect(this.sky);
    this.wind = ctx.createGain(); this.wind.gain.value = 0;
    this.windLP = ctx.createBiquadFilter(); this.windLP.type = "lowpass"; this.windLP.frequency.value = 500; this.windLP.Q.value = 0.5;
    this.windBP = ctx.createBiquadFilter(); this.windBP.type = "bandpass"; this.windBP.frequency.value = 380; this.windBP.Q.value = 0.6;
    this.gust = ctx.createGain(); this.gust.gain.value = 0.6;
    const wsrc = loop(this.pink);
    wsrc.connect(this.windLP).connect(this.windBP).connect(this.gust).connect(this.wind).connect(this.mix.wind);
    this.whistleBP = ctx.createBiquadFilter(); this.whistleBP.type = "bandpass"; this.whistleBP.frequency.value = 820; this.whistleBP.Q.value = 14;
    this.whistle = ctx.createGain(); this.whistle.gain.value = 0;
    wsrc.connect(this.whistleBP).connect(this.whistle).connect(this.gust);
    // falling snow and rain
    this.precipBus = ctx.createGain(); this.precipBus.gain.value = 0.0; this.precipBus.connect(this.mix.precip);
    this.hush = ctx.createGain(); this.hush.gain.value = 0;
    this.hushLP = ctx.createBiquadFilter(); this.hushLP.type = "lowpass"; this.hushLP.frequency.value = 520; this.hushLP.Q.value = 0.3;
    const hsw = ctx.createGain(); hsw.gain.value = 0.7;
    const hl = ctx.createOscillator(); hl.frequency.value = 0.07; const hlg = ctx.createGain(); hlg.gain.value = 0.3; hl.connect(hlg).connect(hsw.gain); hl.start();
    loop(this.brown).connect(this.hushLP).connect(hsw).connect(this.hush).connect(this.precipBus);
    this.snowfallRate = 0; this.rainRate = 0; this.gustiness = 0; this.windN = 0; this.nextGust = 0;

    this.state = { land: 0, lake: 0, ice: 0 };
    this.setSpeaker(this.speaker);
    this._tick = setInterval(() => this._schedule(), 25);
  }

  setLevel(k, v) { this.levels[k] = v; if (this.ctx) this._set(this.mix[k].gain, v, 0.08); }
  _redo() { if (this.last) this.update({ ...this.last, pointerTime: 0 }, this.lastRest); }
  setSnowfall(k) { if (SNOWFALL[k]) this.snowfallKind = k; this._redo(); }
  setWind(k) { if (WINDS[k]) this.windKind = k; this._redo(); }
  setSpeaker(on) {
    this.speaker = !!on;
    if (!this.ctx) return;
    this._set(this.bedSpk.gain, this.speaker ? 6 : 0, 0.1);
    this._redo();
  }
  setGlide(on) { this.glide = !!on; }

  // s: the sampled state under the finger (see app.js sample()); rest: 0 moving .. 1 at rest
  update(s, rest = 0) {
    if (!this.ctx || !this.on) return;
    this.last = s; this.lastRest = rest;
    const t0 = performance.now();
    const relief = 1 - 0.3 * rest;            // stillness is the release: local seats drop about 3 dB
    const land = s.land, lake = s.lake, outside = s.outside;
    const noise = this.speaker ? 0.45 : 1;     // speaker mode: the noise layers come down (D438)
    const voices = ["drone"];

    // Bed: depth sets darkness and beat; the ice lid narrows it; inland it recedes (and snow muffles it further)
    const depthN = Math.min(1, (s.depth || 0) / 400);
    const inland = land ? Math.min(1, (s.shoreKm || 0) / 120) : 0;
    this._set(this.bedLP.frequency, 1100 - 850 * depthN - 500 * inland - 300 * Math.min(1, (s.swe || 0) / 300) * land);
    this._set(this.beatOsc.frequency, D1 * 4 + 0.5 - 0.4 * depthN);
    this._set(this.bedLid.gain, 6 * (s.ice || 0) / 100 * lake);
    this._set(this.bedLid.Q, 0.8 + 1.2 * (s.ice || 0) / 100);
    this._set(this.bedShelf.gain, 4 * depthN * lake);
    this._set(this.bed.gain, (outside ? 0.35 : 1) * (1 - 0.6 * inland) * 0.9);

    // Surface: strings on open water, glass on ice, snowpack on land
    const ice = (s.ice || 0) / 100;
    const water = lake * (1 - ice);
    this._set(this.strings.gain, water * (0.45 + 0.5 * Math.min(1, (s.sst || 0) / 3)) * 0.8);
    this._set(this.strLP.frequency, 420 + 900 * Math.min(1, (s.sst || 0) / 3));
    if (water > 0.15) voices.push("open-water strings");
    const notes = s.regions || [];
    let note = null;
    this.glass.forEach((v, k) => {
      const r = notes[k];
      if (!r) { this._set(v.g.gain, 0); return; }
      const m = regionNote(r.name);
      if (k === 0 && ice > 0.15) note = m;
      if (v.note !== m) { v.note = m; const f = mtof(m); [v.o1, v.o2].forEach((o) => this._set(o.frequency, f, 0.01)); this._set(v.o3.frequency, f * 2.76, 0.01); }
      const beat = 0.3 + 3 * Math.min(1, (s.shear || 0) / 40) + 1.5 * (s.edge || 0);
      this._set(v.o2.frequency, mtof(m) + beat, 0.06);
      this._set(v.g.gain, lake * Math.pow(ice, 0.7) * r.w * 0.9);
    });
    if (lake * ice > 0.15) voices.push("ice glass");
    const swe = Math.min(1, (s.swe || 0) / 250);
    const deep = clamp((swe - 0.3) / 0.5);
    const thinning = Math.min(1, Math.max(0, -(s.sweChange || 0)) / 15);   // melt: the pad breathes deeper (O13)
    this._set(this.snow.gain, land * Math.pow(swe, 0.7) * 0.75);
    this._set(this.snowHi.gain, 1 - deep, TC_SLOW); this._set(this.snowLo.gain, deep * 1.25, TC_SLOW);
    this._set(this.snowLP.frequency, 700 - 300 * swe + 500 * thinning);
    this._set(this.snowLfoG.gain, 0.15 + 0.3 * thinning, TC_SLOW);
    if (land * swe > 0.05) voices.push(deep > 0.5 ? "snowpack (low D and A)" : "snowpack (D and A)");
    this._set(this.surface.gain, relief * (outside ? 0.25 : 1));

    // Motion: crackle on the lake (net loss only, D423), river on land
    this.crackRate = lake * Math.min(6, (s.crackle || 0) / 5);     // grains a second, capped at six
    this._set(this.crackBus.gain, lake * 0.5);
    if (this.crackRate > 0.3) voices.push("breakup crackle");
    const rn = s.river || { prox: 0, size: 0, change: 0, ice: false };
    const muffle = Math.min(1, (s.swe || 0) / 300);
    const riverG = land * rn.prox * (0.25 + 0.75 * rn.size) * 0.55;
    this._set(this.river.gain, riverG * (this.speaker ? 0.7 : 1));
    this._set(this.riverBP.frequency, 450 + 500 * rn.size + 900 * Math.max(0, Math.min(1, rn.change)));
    this._set(this.riverBP.Q, 0.6 + 0.6 * (1 - rn.size));
    this._set(this.riverLP.frequency, (rn.ice ? 900 : 4000) * (1 - 0.65 * muffle) + 300);
    this._set(this.motion.gain, relief);
    if (riverG > 0.05) voices.push("river");

    // Sky: wind with gusts from the data, then falling snow or rain
    const wind = Math.min(1, (s.wind || 0) / 14);
    this.windN = wind;
    this.gustiness = clamp(((s.gust || 0) / Math.max(1, s.wind || 0) - 1.5) / 1.5);   // ERA5 daily max gust / mean wind: 1.5 steady .. 3 squally
    this._set(this.wind.gain, Math.pow(wind, 0.8) * 0.3 * noise, TC_SLOW);
    this._set(this.windLP.frequency, 260 + 700 * wind, TC_SLOW);
    this._set(this.windBP.frequency, 220 + 420 * wind, TC_SLOW);
    this._set(this.whistle.gain, this.windKind === "whistle" ? 0.5 + 0.8 * this.gustiness : 0, TC_SLOW);
    if (wind > 0.1) voices.push(this.gustiness > 0.4 ? "gusty wind" : "wind");
    const pr = s.precip || 0, sf = Math.min(pr, s.snowfall || 0);
    const snowRate = Math.min(8, sf * 0.8);
    this.snowfallRate = this.snowfallKind === "hush" ? 0 : snowRate * (this.snowfallKind === "felt" ? 0.6 : 1);
    this._set(this.hush.gain, this.snowfallKind === "hush" ? Math.min(1, snowRate / 6) * 0.22 * noise : 0, TC_SLOW);
    this.rainRate = Math.min(8, Math.max(0, pr - sf) * 0.6);
    this._set(this.precipBus.gain, 0.6 * (this.speaker ? 0.7 : 1), TC_SLOW);
    this._set(this.sky.gain, 1, TC_SLOW);
    if (snowRate > 0.3) voices.push("falling snow");
    if (this.rainRate > 0.3) voices.push("rain");

    this.cueState = { note, voices };
    this.state = { land, lake, ice };
    this.lastParamTime = performance.now() - t0;
    if (s.pointerTime) this.voiceLog.push(performance.now() - s.pointerTime);
    if (this.voiceLog.length > 200) this.voiceLog.shift();
  }

  // the musical cue at the cursor, for the HUD and the readout
  cue() { return this.cueState; }

  // finger lifted: local seats fade over about 1.5 s, the drone holds at a floor (D425), and the sky (the day's
  // weather, not the place) eases to a floor too (D437)
  lift() {
    if (!this.ctx) return;
    [this.surface.gain, this.motion.gain].forEach((p) => this._set(p, 0, 0.5));
    this._set(this.sky.gain, 0.35, 0.5);
    this.crackRate = 0; this.snowfallRate *= 0.5; this.rainRate *= 0.5;
    this._set(this.bed.gain, 0.45, 0.8);
  }

  activeVoices() {
    if (!this.ctx) return 0;
    const g = (p) => p.value > 0.02;
    return [g(this.bed.gain), g(this.surface.gain) && (g(this.strings.gain) || g(this.glass[0].g.gain) || g(this.snow.gain)),
      g(this.motion.gain) && (g(this.river.gain) || this.crackRate > 0),
      g(this.sky.gain) && (g(this.wind.gain) || g(this.hush.gain) || this.snowfallRate > 0 || this.rainRate > 0)].filter(Boolean).length;
  }

  // grain scheduler: crackle, gusts, falling snow, rain
  _schedule() {
    if (!this.on || !this.ctx) return;
    const now = this.ctx.currentTime, dt = 0.025;
    if (Math.random() < this.crackRate * dt) this._crackGrain(now + Math.random() * dt);
    if (Math.random() < this.snowfallRate * dt) (this.snowfallKind === "felt" ? this._feltGrain : this._flurryGrain).call(this, now + Math.random() * dt);
    if (Math.random() < this.rainRate * dt) this._drop(now + Math.random() * dt);
    // gusts: a swell every few seconds on a gusty day, rare on a steady one; between gusts the wind settles
    if (now >= this.nextGust) {
      const g = this.gustiness, p = this.gust.gain;
      const peak = 0.75 + (0.35 + 0.9 * g) * (0.5 + 0.5 * Math.random()), rise = 0.7 + Math.random() * 1.1, fall = 1.2 + Math.random() * 1.8;
      p.cancelScheduledValues(now); p.setTargetAtTime(peak, now, rise / 3); p.setTargetAtTime(0.6, now + rise, fall / 3);
      if (this.windKind === "whistle") { const f = this.whistleBP.frequency; f.cancelScheduledValues(now); f.setTargetAtTime(700 + 500 * g * Math.random() + 300 * this.windN, now, rise / 3); f.setTargetAtTime(700, now + rise, fall / 3); }
      this.nextGust = now + rise + fall + (8 - 6 * g) * (0.5 + Math.random());
    }
  }

  _burst(at, dur, filterType, f, q, peak, attack, decay, dest) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource(); s.buffer = this.white; const off = Math.random() * 3;
    const flt = ctx.createBiquadFilter(); flt.type = filterType; flt.frequency.value = f; flt.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 0;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(peak, at + attack); g.gain.setTargetAtTime(0, at + attack, decay);
    s.connect(flt).connect(g).connect(dest); s.start(at, off, dur); s.stop(at + dur + 0.05);
  }

  // breakup crackle: far grains are dark, wet and quiet; near grains brighter; onsets softened to 2-3 ms
  _crackGrain(at) {
    const near = Math.random();
    const lp = this.ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1200 + 3500 * near;
    lp.connect(this.crackBus);
    this._burst(at, 0.09, "bandpass", 1500 + Math.random() * 2500, 2.5, 0.05 + 0.12 * near, 0.0025, 0.012 + 0.03 * (1 - near), lp);
  }

  // falling snow, "flurry": soft dark grains of air, 80 ms attack (the old falling form, an octave darker)
  _flurryGrain(at) {
    this._burst(at, 0.7, "bandpass", 450 + Math.random() * 800, 0.9, 0.04, 0.08, 0.2, this.precipBus);
  }

  // falling snow, "felt": a soft low tap on the D pentatonic, D3 to D4, felted (a triangle through a closed lowpass)
  _feltGrain(at) {
    const ctx = this.ctx, m = [50, 52, 54, 57, 59, 62][Math.floor(Math.random() * 6)];
    const o = ctx.createOscillator(); o.type = "triangle"; o.frequency.value = mtof(m);
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 900; lp.Q.value = 0.3;
    const g = ctx.createGain(); g.gain.value = 0;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.05, at + 0.03); g.gain.setTargetAtTime(0, at + 0.03, 0.22);
    o.connect(lp).connect(g).connect(this.precipBus); o.start(at); o.stop(at + 1.4);
  }

  // rain: round low drops with a short fall, 6 ms attack
  _drop(at) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); const f = 520 + Math.random() * 420;
    o.frequency.setValueAtTime(f, at); o.frequency.exponentialRampToValueAtTime(f * 0.7, at + 0.06);
    const g = ctx.createGain(); g.gain.value = 0;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.03, at + 0.006); g.gain.setTargetAtTime(0, at + 0.006, 0.045);
    o.connect(g).connect(this.precipBus); o.start(at); o.stop(at + 0.3);
  }
}
