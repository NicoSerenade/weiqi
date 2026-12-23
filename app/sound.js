// Sounds: real Yunzi stones on wood, guqin music, and a bamboo grove with birds and a stream.
'use strict';

const Sound = (() => {
    let ctx = null, buffers = [], lastPick = -1, fallback = [];
    const S = { stones: true, music: true, nature: true, musicVol: 0.45, natureVol: 0.35 };
    let onChange = () => {};

    function audioCtx() {
        if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { ctx = null; } }
        if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
        return ctx;
    }

    async function loadStones() {
        const c = audioCtx();
        for (let i = 1; i <= 5; i++) {
            const url = `sounds/stone${i}.wav`;
            try {
                const res = await fetch(url);
                buffers.push(await c.decodeAudioData(await res.arrayBuffer()));
            } catch { fallback.push(url); }
        }
    }

    // A stone: one of five real takes, never the same twice in a row, a little varied in pitch and weight
    const STONE_VOL = 0.6; // the stones at 60% of their recorded loudness
    function stone(capture) {
        if (!S.stones) return;
        const c = audioCtx();
        if (c && buffers.length) {
            let k; do { k = Math.floor(Math.random() * buffers.length); } while (buffers.length > 1 && k === lastPick);
            lastPick = k;
            const src = c.createBufferSource(), g = c.createGain();
            src.buffer = buffers[k];
            src.playbackRate.value = 0.96 + Math.random() * 0.07;
            g.gain.value = STONE_VOL * (capture ? 1 : 0.85) * (0.9 + Math.random() * 0.1);
            src.connect(g).connect(c.destination);
            src.start();
            if (capture) { // the captured stones go back to the bowl: a soft second click
                const s2 = c.createBufferSource(), g2 = c.createGain();
                s2.buffer = buffers[(k + 2) % buffers.length]; s2.playbackRate.value = 1.12; g2.gain.value = STONE_VOL * 0.28;
                s2.connect(g2).connect(c.destination); s2.start(c.currentTime + 0.16);
            }
        } else if (fallback.length) {
            const a = new Audio(fallback[Math.floor(Math.random() * fallback.length)]);
            a.volume = STONE_VOL * 0.85; a.play().catch(() => {});
        }
    }

    // ---------- music ----------
    const tracks = (window.TRACKS || []).slice();
    let order = [], pos = -1;
    const music = new Audio();
    music.preload = 'auto';
    const nature = new Audio('sounds/nature.m4a');
    nature.loop = true;
    nature.preload = 'auto';

    function shuffle() {
        order = tracks.map((_, i) => i);
        for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    }
    function current() { return pos >= 0 && order.length ? tracks[order[pos]] : null; }
    function next() {
        if (!tracks.length) return;
        if (!order.length || pos >= order.length - 1) { const last = order[pos]; shuffle(); if (order[0] === last && order.length > 1) order.push(order.shift()); pos = 0; }
        else pos++;
        music.src = 'music/' + current().file;
        if (S.music) fadeIn(music, S.musicVol);
        onChange();
    }
    music.addEventListener('ended', () => setTimeout(next, 2500)); // a breath between pieces

    function fadeIn(a, vol) {
        a.volume = 0;
        const p = a.play();
        if (p) p.catch(() => armGesture());
        const t0 = performance.now();
        const step = () => { const k = Math.min(1, (performance.now() - t0) / 2500); a.volume = vol * k; if (k < 1 && !a.paused) requestAnimationFrame(step); };
        requestAnimationFrame(step);
    }
    function fadeOut(a) {
        const v0 = a.volume, t0 = performance.now();
        const step = () => { const k = Math.min(1, (performance.now() - t0) / 900); a.volume = v0 * (1 - k); if (k < 1) requestAnimationFrame(step); else a.pause(); };
        requestAnimationFrame(step);
    }

    // Browsers wait for a first click before playing sound
    let gestureArmed = false;
    function armGesture() {
        if (gestureArmed) return;
        gestureArmed = true;
        const go = () => { gestureArmed = false; document.removeEventListener('pointerdown', go, true); document.removeEventListener('keydown', go, true); audioCtx(); apply(); };
        document.addEventListener('pointerdown', go, true);
        document.addEventListener('keydown', go, true);
    }

    function apply() {
        if (S.music) { if (!current()) next(); else if (music.paused) fadeIn(music, S.musicVol); else music.volume = S.musicVol; }
        else if (!music.paused) fadeOut(music);
        if (S.nature) { if (nature.paused) fadeIn(nature, S.natureVol); else nature.volume = S.natureVol; }
        else if (!nature.paused) fadeOut(nature);
        onChange();
    }

    function init(saved, changed) {
        Object.assign(S, saved || {});
        onChange = changed || onChange;
        loadStones();
        apply();
    }

    return {
        init, stone, next, apply, current,
        get settings() { return S; },
        set(key, value) { S[key] = value; apply(); },
        playing: () => !music.paused,
    };
})();
