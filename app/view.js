// Draws the board on a canvas: wood, ink grid, stones, territory and hints.
'use strict';

const INK = '#2a1f18';

function rng(seed) { // mulberry32
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

class BoardView {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.n = 9;
        this.coords = true;
        this.pos = null;
        this.layers = {};          // what to draw on top: last, hints, own, ghostColor, mark
        this.hover = -1;
        this.anim = [];            // stones appearing or leaving
        this.onPlay = () => {};
        this.static = null;
        this.wobble = new Map();

        const finger = matchMedia('(hover: none)'); // a finger doesn't hover: no ghost stone stays behind after a tap
        canvas.addEventListener('mousemove', e => { if (!finger.matches) this.setHover(this.pick(e)); });
        canvas.addEventListener('mouseleave', () => this.setHover(-1));
        canvas.addEventListener('click', e => { const i = this.pick(e); if (i >= 0) this.onPlay(i); });
        new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    }

    resize() {
        const box = this.canvas.parentElement.getBoundingClientRect();
        const side = Math.max(200, Math.floor(Math.min(box.width, box.height)));
        if (side === this.side) return;
        this.side = side;
        this.dpr = window.devicePixelRatio || 1;
        this.canvas.style.width = side + 'px';
        this.canvas.style.height = side + 'px';
        this.canvas.width = Math.round(side * this.dpr);
        this.canvas.height = Math.round(side * this.dpr);
        this.static = null;
        this.draw();
    }

    setup(n, coords) {
        if (n !== this.n || coords !== this.coords) { this.n = n; this.coords = coords; this.static = null; this.wobble.clear(); }
        this.draw();
    }

    geometry() {
        const f = this.coords ? 0.95 : 0.62;
        const cell = this.side / (this.n - 1 + 2 * f);
        return { cell, m: f * cell };
    }

    xy(i) {
        const { cell, m } = this.geometry();
        return [m + (i % this.n) * cell, m + Math.floor(i / this.n) * cell];
    }

    pick(e) {
        const r = this.canvas.getBoundingClientRect();
        const { cell, m } = this.geometry();
        const x = Math.round((e.clientX - r.left - m) / cell);
        const y = Math.round((e.clientY - r.top - m) / cell);
        if (x < 0 || y < 0 || x >= this.n || y >= this.n) return -1;
        const [cx, cy] = this.xy(y * this.n + x);
        if (Math.hypot(e.clientX - r.left - cx, e.clientY - r.top - cy) > cell * 0.55) return -1;
        return y * this.n + x;
    }

    setHover(i) { if (i !== this.hover) { this.hover = i; this.draw(); } }

    // ---------- the wood and the grid, drawn once per size ----------
    buildStatic() {
        const c = document.createElement('canvas');
        c.width = this.canvas.width; c.height = this.canvas.height;
        const g = c.getContext('2d');
        g.scale(this.dpr, this.dpr);
        const S = this.side, rand = rng(7 + this.n);

        g.fillStyle = '#dcaa72';
        g.fillRect(0, 0, S, S);
        // grain: long, slightly wavy strokes, lighter and darker than the wood
        for (let k = 0; k < 150; k++) {
            const y0 = rand() * S, amp = 2 + rand() * 7, freq = 0.002 + rand() * 0.006, ph = rand() * 6.28;
            const dark = rand() < 0.62;
            g.strokeStyle = dark ? `rgba(160, 98, 50, ${0.05 + rand() * 0.10})` : `rgba(246, 214, 160, ${0.08 + rand() * 0.14})`;
            g.lineWidth = 0.5 + rand() * (rand() < 0.15 ? 4 : 1.4);
            g.beginPath();
            for (let x = -10; x <= S + 10; x += 8) {
                const y = y0 + Math.sin(x * freq + ph) * amp + Math.sin(x * freq * 3.1 + ph * 2) * amp * 0.25;
                x < 0 ? g.moveTo(x, y) : g.lineTo(x, y);
            }
            g.stroke();
        }

        const { cell, m } = this.geometry(), n = this.n;
        const lw = Math.max(1, S / 700);
        const line = (x1, y1, x2, y2, w) => {
            const steps = Math.max(2, Math.round(Math.hypot(x2 - x1, y2 - y1) / Math.max(cell * 2, 90)));
            const nx = -(y2 - y1), ny = x2 - x1, len = Math.hypot(nx, ny);
            const pts = [];
            for (let s = 0; s <= steps; s++) {
                const t = s / steps, off = (s === 0 || s === steps) ? 0 : (rand() - 0.5) * lw * 0.55;
                pts.push([x1 + (x2 - x1) * t + nx / len * off, y1 + (y2 - y1) * t + ny / len * off]);
            }
            g.lineWidth = w;
            g.beginPath();
            g.moveTo(pts[0][0], pts[0][1]);
            for (let s = 1; s < pts.length - 1; s++) {
                const mx = (pts[s][0] + pts[s + 1][0]) / 2, my = (pts[s][1] + pts[s + 1][1]) / 2;
                g.quadraticCurveTo(pts[s][0], pts[s][1], mx, my);
            }
            g.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
            g.stroke();
        };
        g.strokeStyle = 'rgba(42, 31, 24, 0.86)';
        g.lineCap = 'round';
        const end = m + (n - 1) * cell;
        for (let k = 0; k < n; k++) {
            const p = m + k * cell, edge = k === 0 || k === n - 1;
            line(m, p, end, p, edge ? lw * 1.7 : lw);
            line(p, m, p, end, edge ? lw * 1.7 : lw);
        }
        g.fillStyle = INK;
        for (const i of starPoints(n)) {
            const [x, y] = this.xy(i);
            g.beginPath(); g.arc(x, y, Math.max(2, cell * 0.085), 0, 7); g.fill();
        }
        if (this.coords) {
            g.fillStyle = 'rgba(74, 36, 22, 0.62)';
            g.font = `500 ${Math.max(9, cell * 0.30)}px Lora, Georgia, serif`;
            g.textAlign = 'center'; g.textBaseline = 'middle';
            for (let k = 0; k < n; k++) {
                const p = m + k * cell;
                g.fillText(LETTERS[k], p, m * 0.42);
                g.fillText(LETTERS[k], p, S - m * 0.42);
                g.fillText(String(n - k), m * 0.42, p);
                g.fillText(String(n - k), S - m * 0.42, p);
            }
        }
        this.static = c;
    }

    // ---------- stones ----------
    stonePath(g, i, cx, cy, r) {
        let w = this.wobble.get(i);
        if (!w) { const rr = rng(1000 + i * 31); w = Array.from({ length: 10 }, () => 1 + (rr() - 0.5) * 0.025); this.wobble.set(i, w); }
        const k = w.length, pts = w.map((f, j) => { const a = j / k * Math.PI * 2; return [cx + Math.cos(a) * r * f, cy + Math.sin(a) * r * f]; });
        g.beginPath();
        const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        let s = mid(pts[k - 1], pts[0]);
        g.moveTo(s[0], s[1]);
        for (let j = 0; j < k; j++) { const e = mid(pts[j], pts[(j + 1) % k]); g.quadraticCurveTo(pts[j][0], pts[j][1], e[0], e[1]); }
        g.closePath();
    }

    stone(g, i, color, opts = {}) {
        const { cell } = this.geometry();
        const [cx, cy] = this.xy(i);
        const r = cell * 0.475 * (opts.scale || 1);
        g.save();
        g.globalAlpha = opts.alpha == null ? 1 : opts.alpha;
        if (!opts.ghost && !opts.teach) {
            g.fillStyle = 'rgba(37, 17, 16, 0.30)';
            g.beginPath(); g.arc(cx + r * 0.08, cy + r * 0.11, r, 0, 7); g.fill();
        }
        this.stonePath(g, i, cx, cy, r);
        // Yunzi stones: matte, lit softly from the top left, no shine
        const lx = cx - r * 0.38, ly = cy - r * 0.42;
        const grad = g.createRadialGradient(lx, ly, r * 0.05, cx, cy, r * 1.05);
        if (color === BLACK) {
            grad.addColorStop(0, '#4a4239'); grad.addColorStop(0.35, '#29241f'); grad.addColorStop(1, '#100d0b');
            g.fillStyle = grad; g.fill();
            g.strokeStyle = opts.teach ? '#a9481a' : '#0a0807'; g.lineWidth = opts.teach ? Math.max(1.6, r * 0.1) : Math.max(1, r * 0.05); g.stroke();
        } else {
            grad.addColorStop(0, '#fffcf4'); grad.addColorStop(0.45, '#f4ead8'); grad.addColorStop(1, '#d9c8ab');
            g.fillStyle = grad; g.fill();
            g.strokeStyle = opts.teach ? '#a9481a' : 'rgba(60, 42, 30, 0.8)'; g.lineWidth = opts.teach ? Math.max(1.6, r * 0.1) : Math.max(1, r * 0.055); g.stroke();
        }
        g.restore();
    }

    // ---------- everything ----------
    draw() {
        if (!this.side) return;
        if (!this.static) this.buildStatic();
        const g = this.ctx, now = performance.now();
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.drawImage(this.static, 0, 0);
        g.scale(this.dpr, this.dpr);
        const pos = this.pos;
        if (!pos) return;
        const { cell } = this.geometry();
        const L = this.layers;

        this.anim = this.anim.filter(a => now - a.t < a.d);
        const appearing = new Map(this.anim.filter(a => a.kind === 'in').map(a => [a.i, a]));

        for (const a of this.anim) if (a.kind === 'out') {
            const k = (now - a.t) / a.d;
            this.stone(g, a.i, a.color, { alpha: 1 - k, scale: 1 - k * 0.15 });
        }

        for (let i = 0; i < pos.grid.length; i++) {
            const c = pos.grid[i];
            if (!c) continue;
            const dead = L.own && L.own[i] * c < -0.45;
            const a = appearing.get(i);
            let scale = 1, alpha = dead ? 0.42 : 1;
            if (a) { const k = Math.min(1, (now - a.t) / a.d); scale = 1.1 - 0.1 * k; alpha *= 0.4 + 0.6 * k; }
            this.stone(g, i, c, { scale, alpha });
        }

        if (L.own) {
            for (let i = 0; i < L.own.length; i++) {
                const o = L.own[i], c = pos.grid[i];
                if (Math.abs(o) < 0.4 || (c && o * c > -0.45)) continue;
                const [x, y] = this.xy(i), s = cell * 0.34 * Math.min(1, 0.45 + Math.abs(o) * 0.6);
                g.fillStyle = o > 0 ? 'rgba(35, 24, 20, 0.82)' : 'rgba(251, 241, 228, 0.9)';
                g.beginPath(); g.roundRect(x - s / 2, y - s / 2, s, s, s * 0.22); g.fill();
                if (o < 0) { g.strokeStyle = 'rgba(42, 31, 24, 0.55)'; g.lineWidth = 1; g.stroke(); }
            }
        }

        if (L.teach) for (const t of L.teach) if (t.i >= 0 && !pos.grid[t.i]) this.stone(g, t.i, t.c, { alpha: 0.55, teach: true });

        // The last move: one brush dot (丶), a small teardrop, ink on white, rice paper on black
        if (L.last != null && L.last >= 0 && pos.grid[L.last]) {
            const [x, y] = this.xy(L.last), black = pos.grid[L.last] === BLACK;
            const len = cell * 0.24, R = len * 0.3, hx = len / 2 - R;
            g.save();
            g.translate(x, y); g.rotate(0.7);
            g.fillStyle = black ? 'rgba(246, 234, 214, 0.85)' : 'rgba(42, 31, 24, 0.78)';
            g.beginPath();
            g.moveTo(-len / 2, -R * 0.1);
            g.quadraticCurveTo(-len * 0.05, -R * 1.15, hx, -R);
            g.arc(hx, 0, R, -Math.PI / 2, Math.PI / 2);
            g.quadraticCurveTo(-len * 0.1, R * 0.55, -len / 2, -R * 0.1);
            g.closePath(); g.fill();
            g.restore();
        }

        if (L.mark != null && L.mark >= 0 && !pos.grid[L.mark]) {
            const [x, y] = this.xy(L.mark);
            g.strokeStyle = '#a9481a'; g.lineWidth = Math.max(1.5, cell * 0.07);
            g.setLineDash([cell * 0.09, cell * 0.08]);
            g.beginPath(); g.arc(x, y, cell * 0.3, 0, 7); g.stroke();
            g.setLineDash([]);
        }

        if (L.hints) {
            for (const h of L.hints) {
                if (h.i < 0 || pos.grid[h.i]) continue;
                const [x, y] = this.xy(h.i), r = cell * 0.4, v = Math.round(h.gain), text = v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0';
                g.fillStyle = h.best ? '#c9622f' : 'rgba(232, 167, 126, 0.92)';
                g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
                g.strokeStyle = 'rgba(42, 31, 24, 0.6)'; g.lineWidth = 1; g.stroke();
                if (h.played) { // going over a game: the move that was really played
                    g.strokeStyle = INK; g.lineWidth = Math.max(2, cell * 0.075);
                    g.beginPath(); g.arc(x, y, r * 1.06, 0, 7); g.stroke();
                }
                g.fillStyle = h.best ? '#fbf1e4' : '#46261a';
                g.font = `600 ${r * (text.length > 2 ? 0.92 : 1.1)}px Lora, Georgia, serif`;
                g.textAlign = 'center'; g.textBaseline = 'middle';
                g.fillText(text, x, y + r * 0.05);
            }
        }

        if (L.ghostColor && this.hover >= 0 && !pos.grid[this.hover]) {
            this.stone(g, this.hover, L.ghostColor, { alpha: L.ghostTeach ? 0.35 : 0.42, ghost: true, teach: !!L.ghostTeach });
        }

        if (this.anim.length && !this.raf) {
            this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
        }
    }

    placed(i) { this.anim.push({ kind: 'in', i, t: performance.now(), d: 150 }); }
    removed(list, color) { const t = performance.now(); list.forEach(i => this.anim.push({ kind: 'out', i, color, t, d: 260 })); }
}
