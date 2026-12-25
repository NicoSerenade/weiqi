// Talks to KataGo through the Mac app (window.webkit.messageHandlers.engine).
// Commands go one at a time; each answer ends with an empty line (GTP).
'use strict';

class Engine {
    constructor() {
        const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.engine;
        this.native = !!h;
        this.handler = h;
        this.queue = [];
        this.cur = null;
        this.state = this.native ? 'idle' : 'absent'; // idle, loading, ready, failed, absent
        this.onState = () => {};
        window.__engine = { receive: ([stream, line]) => this.receive(stream, line) };
    }

    post(msg) { if (this.handler) this.handler.postMessage(msg); }

    setState(s, detail) { this.state = s; this.onState(s, detail); }

    start() {
        if (!this.native) return Promise.reject(new Error('absent'));
        this.queue.forEach(c => c.reject(new Error('restart')));
        if (this.cur) this.cur.reject(new Error('restart'));
        this.queue = []; this.cur = null;
        this.setState('loading');
        this.post({ type: 'start' });
        return this.cmd('name').then(() => this.setState('ready'));
    }

    cmd(text) {
        return new Promise((resolve, reject) => {
            this.queue.push({ text, resolve, reject, started: false, body: [] });
            this.pump();
        });
    }

    pump() {
        if (this.cur || !this.queue.length) return;
        this.cur = this.queue.shift();
        this.post({ type: 'send', text: this.cur.text });
    }

    receive(stream, line) {
        if (stream === 'fatal') { this.fail(line); return; }
        if (stream === 'exit') { this.fail('exit ' + line); return; }
        if (stream === 'err') { return; }
        if (stream === 'online') { try { window.__online && window.__online(JSON.parse(line)); } catch (e) { console.warn(e); } return; }
        const c = this.cur;
        if (!c) return;
        if (!c.started) {
            if (line[0] === '=' || line[0] === '?') {
                c.started = true;
                c.ok = line[0] === '=';
                const rest = line.replace(/^[=?]\d*\s?/, '');
                if (rest) c.body.push(rest);
            }
            return;
        }
        if (line === '') {
            this.cur = null;
            const text = c.body.join('\n').trim();
            if (c.ok) c.resolve(text); else c.reject(new Error(text || 'error'));
            this.pump();
            return;
        }
        c.body.push(line);
    }

    fail(why) {
        const all = (this.cur ? [this.cur] : []).concat(this.queue);
        this.cur = null; this.queue = [];
        all.forEach(c => c.reject(new Error(why)));
        this.setState('failed', why);
    }
}

// Reads kata-analyze style output into numbers from Black's point of view.
function parseAnalysis(text, n, toPlay) {
    const s = ' ' + text.replace(/\s+/g, ' ') + ' ';
    const sign = toPlay === 'B' ? 1 : -1;
    const out = { moves: [], own: null, leadB: null, winB: null, play: null };

    const playM = s.match(/ play (\S+) $/);
    if (playM) out.play = playM[1];

    const ownI = s.indexOf(' ownership ');
    let body = s;
    if (ownI >= 0) {
        const nums = s.slice(ownI + 11).trim().split(' ').slice(0, n * n).map(Number);
        if (nums.length === n * n && nums.every(x => !isNaN(x))) out.own = nums.map(x => x * sign);
        body = s.slice(0, ownI);
    }

    const kv = seg => {
        const t = seg.trim().split(' '), o = {};
        for (let k = 0; k < t.length; k++) {
            if (t[k] === 'pv') { o.pv = t.slice(k + 1); break; }
            if (k + 1 < t.length) { o[t[k]] = t[k + 1]; k++; }
        }
        return o;
    };

    const rootI = body.indexOf(' rootInfo ');
    let root = null;
    if (rootI >= 0) {
        const after = body.slice(rootI + 10);
        const end = after.indexOf(' info move ');
        root = kv(end >= 0 ? after.slice(0, end) : after);
        body = body.slice(0, rootI) + (end >= 0 ? after.slice(end) : '');
    }

    for (const seg of body.split(' info move ').slice(1)) {
        const t = seg.trim().split(' ');
        const o = kv(t.slice(1).join(' '));
        out.moves.push({
            v: t[0],
            order: +o.order,
            visits: +o.visits,
            leadB: +o.scoreLead * sign,
            winB: toPlay === 'B' ? +o.winrate : 1 - +o.winrate,
        });
    }
    out.moves.sort((a, b) => a.order - b.order);

    // Who's ahead: after the move KataGo studied most. The root's own average is skewed by the human level.
    const main = out.moves.reduce((m, x) => (!m || x.visits > m.visits ? x : m), null);
    if (main) { out.leadB = main.leadB; out.winB = main.winB; }
    else if (root) {
        out.leadB = +root.scoreLead * sign;
        out.winB = toPlay === 'B' ? +root.winrate : 1 - +root.winrate;
    }
    return out;
}
