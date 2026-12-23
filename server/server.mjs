// Weiqi room server. Runs inside the Mac app only while a room is open, listening on this Mac alone
// (127.0.0.1). Friends reach it through a temporary Cloudflare tunnel address.
// One room at a time. Either the host (the Mac app) plays, and invites one opponent and one teacher,
// or the host teaches, and invites two players (p1 starts as Black). Each invitation works once.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const WEB = path.resolve(process.env.WEIQI_WEB || '');
const HOST_SECRET = process.env.WEIQI_HOST_SECRET || '';
if (!WEB || HOST_SECRET.length < 32) { console.error('missing WEIQI_WEB or WEIQI_HOST_SECRET'); process.exit(2); }

// The same rules the board uses
const rulesCtx = {};
vm.createContext(rulesCtx);
vm.runInContext(fs.readFileSync(path.join(WEB, 'rules.js'), 'utf8') + '\n;this.Go = { Position, BLACK, WHITE, colorOf, letterOf };', rulesCtx);
const { Position, BLACK, WHITE, colorOf } = rulesCtx.Go;

const token = () => crypto.randomBytes(18).toString('base64url');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const other = c => (c === 'B' ? 'W' : 'B');

// ---------- static files ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg' };
const HEADERS = {
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
};

function serve(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, HEADERS).end(); return; }
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400, HEADERS).end(); return; }
    if (rel === '/') rel = '/index.html';
    const file = path.resolve(WEB, '.' + rel);
    if (!file.startsWith(WEB + path.sep) || !TYPES[path.extname(file)]) { res.writeHead(404, HEADERS).end('Not found'); return; }
    fs.stat(file, (err, st) => {
        if (err || !st.isFile()) { res.writeHead(404, HEADERS).end('Not found'); return; }
        const head = { ...HEADERS, 'Content-Type': TYPES[path.extname(file)], 'Accept-Ranges': 'bytes' };
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
        if (range) { // audio seeking
            const start = range[1] ? +range[1] : st.size - +range[2];
            const end = range[1] && range[2] ? Math.min(+range[2], st.size - 1) : st.size - 1;
            if (!(start >= 0 && start <= end)) { res.writeHead(416, { ...head, 'Content-Range': `bytes */${st.size}` }).end(); return; }
            res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
            if (req.method === 'HEAD') { res.end(); return; }
            fs.createReadStream(file, { start, end }).pipe(res);
            return;
        }
        res.writeHead(200, { ...head, 'Content-Length': st.size });
        if (req.method === 'HEAD') { res.end(); return; }
        fs.createReadStream(file).pipe(res);
    });
}

// ---------- a small WebSocket (RFC 6455) ----------
const MAX_FRAME = 256 * 1024;
class Socket {
    constructor(sock) {
        this.sock = sock; this.buf = Buffer.alloc(0); this.parts = []; this.open = true;
        this.onmessage = () => {}; this.onclose = () => {};
        this.bucket = { n: 40, t: Date.now() };
        sock.on('data', d => this.data(d));
        sock.on('close', () => this.closed());
        sock.on('error', () => this.closed());
        sock.setNoDelay(true);
    }
    closed() { if (!this.open) return; this.open = false; this.onclose(); }
    close() { if (this.open) { try { this.sock.end(Buffer.from([0x88, 0])); } catch {} this.sock.destroy(); this.closed(); } }
    send(obj) {
        if (!this.open) return;
        const p = Buffer.from(JSON.stringify(obj));
        let h;
        if (p.length < 126) h = Buffer.from([0x81, p.length]);
        else if (p.length < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(p.length, 2); }
        else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(p.length), 2); }
        this.sock.write(Buffer.concat([h, p]));
    }
    ping() { if (this.open) this.sock.write(Buffer.from([0x89, 0])); }
    data(d) {
        this.buf = Buffer.concat([this.buf, d]);
        while (this.buf.length >= 2) {
            const b0 = this.buf[0], b1 = this.buf[1], op = b0 & 15, fin = b0 & 128, masked = b1 & 128;
            let len = b1 & 127, off = 2;
            if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
            else if (len === 127) { if (this.buf.length < 10) return; const big = this.buf.readBigUInt64BE(2); if (big > BigInt(MAX_FRAME)) { this.close(); return; } len = Number(big); off = 10; }
            if (!masked || len > MAX_FRAME) { this.close(); return; }
            if (this.buf.length < off + 4 + len) return;
            const mask = this.buf.subarray(off, off + 4), payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
            for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
            this.buf = this.buf.subarray(off + 4 + len);
            if (op === 8) { this.close(); return; }
            if (op === 9) { this.sock.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload.subarray(0, 125)])); continue; }
            if (op === 10) continue;
            if (op === 1 || op === 0) {
                this.parts.push(payload);
                if (Buffer.concat(this.parts).length > MAX_FRAME) { this.close(); return; }
                if (fin) { const text = Buffer.concat(this.parts).toString('utf8'); this.parts = []; this.message(text); }
            }
        }
    }
    message(text) {
        const now = Date.now(), b = this.bucket; // about 20 messages a second, bursts of 40
        b.n = Math.min(40, b.n + (now - b.t) / 50); b.t = now;
        if (b.n < 1) return;
        b.n -= 1;
        let m; try { m = JSON.parse(text); } catch { return; }
        if (m && typeof m === 'object' && typeof m.t === 'string') this.onmessage(m);
    }
}

// ---------- the room ----------
let room = null;
const clients = new Set(); // { ws, role }
const ONLINE = role => [...clients].some(c => c.role === role);

const TIME_LIMITS = { main: [0, 180 * 60e3], periods: [1, 30], period: [5e3, 30 * 60e3], stones: [1, 50], inc: [0, 120e3] };
function cleanTime(t) {
    const sys = ['none', 'byoyomi', 'fischer', 'canadian', 'absolute'].includes(t && t.system) ? t.system : 'none';
    const num = (k, d) => { const v = Number(t && t[k]); const [lo, hi] = TIME_LIMITS[k]; return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d; };
    const out = { system: sys, main: num('main', 600e3), periods: num('periods', 5), period: num('period', 30e3), stones: num('stones', 15), inc: num('inc', 10e3) };
    if (sys === 'absolute' || sys === 'fischer') out.main = Math.max(out.main, 60e3);
    return out;
}
function freshClock(time) { return { main: time.main, periods: time.periods, left: time.period, stones: time.stones, ot: time.main === 0 }; }

function msToFlag(c, elapsed) {
    const t = room.time, k = room.clocks[c];
    switch (t.system) {
        case 'absolute': case 'fischer': return k.main - elapsed;
        case 'byoyomi': return k.main + k.periods * t.period - elapsed;
        case 'canadian': return (k.ot ? k.left : k.main + t.period) - elapsed;
        default: return Infinity;
    }
}

// Charges the time a move took. Returns false if the player ran out.
function charge(c, e) {
    const t = room.time, k = room.clocks[c];
    switch (t.system) {
        case 'absolute': k.main -= e; return k.main > 0;
        case 'fischer': k.main -= e; if (k.main <= 0) return false; k.main += t.inc; return true;
        case 'byoyomi': {
            if (e <= k.main) { k.main -= e; return true; }
            const over = e - k.main; k.main = 0;
            k.periods -= Math.floor(over / t.period);
            return k.periods > 0;
        }
        case 'canadian': {
            let rest = e;
            if (!k.ot) {
                if (rest <= k.main) { k.main -= rest; return true; }
                rest -= k.main; k.main = 0; k.ot = true; k.left = t.period; k.stones = t.stones;
            }
            k.left -= rest;
            if (k.left <= 0) return false;
            if (--k.stones === 0) { k.stones = t.stones; k.left = t.period; }
            return true;
        }
        default: return true;
    }
}

let flagTimer = null;
function armFlag() {
    clearTimeout(flagTimer);
    if (!room || !room.started || room.over || room.time.system === 'none') return;
    const c = toPlay();
    const ms = msToFlag(c, Date.now() - room.turnStart);
    flagTimer = setTimeout(() => {
        if (!room || room.over || toPlay() !== c) return;
        if (msToFlag(c, Date.now() - room.turnStart) <= 0) finish({ winner: other(c), result: `${other(c) === 'B' ? 'Black' : 'White'} wins on time` });
        else armFlag();
    }, Math.max(20, Math.min(ms + 30, 2 ** 31 - 1)));
}

function cur() { return room.positions[room.positions.length - 1]; }
function toPlay() { return cur().toPlay === BLACK ? 'B' : 'W'; }

function createRoom(opts) {
    const n = [9, 13, 19].includes(opts.n) ? opts.n : 9;
    const hostTeaches = opts.hostColor === 'T';
    const hc = opts.hostColor === 'W' ? 'W' : 'B';
    const guests = hostTeaches ? ['p1', 'p2'] : ['opponent', 'teacher'];
    const handicap = Number.isInteger(opts.handicap) && opts.handicap >= 2 && opts.handicap <= 9 ? opts.handicap : 0;
    const setup = Array.isArray(opts.setup) ? opts.setup.filter(v => typeof v === 'string' && v.length <= 3).slice(0, 9) : [];
    const p0 = new Position(n);
    for (const v of setup) { const i = p0.fromVertex(v); if (i != null && i >= 0) p0.grid[i] = BLACK; }
    p0.toPlay = setup.length ? WHITE : BLACK;
    const time = cleanTime(opts.time);
    clearTimeout(flagTimer);
    room = {
        n, komi: handicap ? 0.5 : 7.5, setup, moves: [], positions: [p0], over: null, time,
        clocks: { B: freshClock(time), W: freshClock(time) }, started: false, turnStart: 0, scoring: false,
        seats: hostTeaches ? { p1: 'B', p2: 'W' } : { host: hc, opponent: other(hc) },
        teacherRole: hostTeaches ? 'host' : 'teacher',
        invites: Object.fromEntries(guests.map(r => [r, token()])),
        secrets: Object.fromEntries(guests.map(r => [r, null])),
        joined: Object.fromEntries(guests.map(r => [r, false])),
        teach: [], undoAsk: null, analyses: new Map(),
    };
    for (const c of clients) if (c.role !== 'host') { c.ws.send({ t: 'closed' }); c.ws.close(); }
    return room;
}

// The game starts (and the clocks run) once every player seat is taken
const allSeated = () => Object.keys(room.seats).every(r => r === 'host' || room.joined[r]);
const isPlayer = role => !!room && Object.prototype.hasOwnProperty.call(room.seats, role);

function stateFor(role) {
    const now = Date.now();
    return {
        t: 'state',
        you: { role, color: room.seats[role] || null, teacher: role === room.teacherRole },
        game: { n: room.n, komi: room.komi, setup: room.setup, moves: room.moves, over: room.over },
        time: room.time, clocks: room.clocks, started: room.started, scoring: room.scoring,
        running: room.started && !room.over ? toPlay() : null,
        elapsed: room.started && !room.over ? now - room.turnStart : 0,
        hostTeaches: room.teacherRole === 'host',
        players: {
            seats: Object.entries(room.seats).map(([r, c]) => ({ role: r, color: c, online: ONLINE(r), joined: r === 'host' || room.joined[r] })),
            teacher: { role: room.teacherRole, online: ONLINE(room.teacherRole), joined: room.teacherRole === 'host' || room.joined[room.teacherRole] },
        },
        teach: room.teach, undoAsk: room.undoAsk,
    };
}

// KataGo's suggested moves go only to the teacher (and the host, whose Mac computed them);
// the players get the score and the territory without them
function analysisFor(role, msg) {
    if (role === room.teacherRole || role === 'host') return msg;
    return { ...msg, data: { ...msg.data, moves: [] } };
}

function broadcast() { if (room) for (const c of clients) if (c.role) c.ws.send(stateFor(c.role)); }

function finish(over) {
    room.over = over; room.scoring = false; room.undoAsk = null;
    clearTimeout(flagTimer);
    broadcast();
}

function play(role, v) {
    const c = room.seats[role];
    if (!room.started || room.over || room.scoring || toPlay() !== c) return;
    const p = cur(), i = v === 'pass' ? -1 : p.fromVertex(v);
    if (i == null) return;
    const r = p.play(i, colorOf(c));
    if (!r.pos) return;
    const e = Date.now() - room.turnStart;
    if (!charge(c, e)) { finish({ winner: other(c), result: `${other(c) === 'B' ? 'Black' : 'White'} wins on time` }); return; }
    room.moves.push({ c, v: i < 0 ? 'pass' : p.toVertex(i) });
    room.positions.push(r.pos);
    room.turnStart = Date.now();
    room.teach = []; room.undoAsk = null;
    const m = room.moves;
    if (m.length >= 2 && m[m.length - 1].v === 'pass' && m[m.length - 2].v === 'pass') room.scoring = true;
    armFlag();
    broadcast();
}

function undo(role) { // takes back the asker's last move (and the reply after it, if any)
    const c = room.seats[role];
    let m = room.moves.length;
    while (m > 0) { m--; if (room.moves[m].c === c) break; }
    if (m < 0 || !room.moves.length || room.moves[m].c !== c) return;
    room.moves.splice(m); room.positions.splice(m + 1);
    for (const key of [...room.analyses.keys()]) if (key > m) room.analyses.delete(key);
    room.over = null; room.scoring = false; room.teach = []; room.undoAsk = null;
    room.turnStart = Date.now();
    armFlag();
    broadcast();
}

function handle(cl, m) {
    if (m.t === 'ping') { cl.ws.send({ t: 'pong' }); return; }
    if (!cl.role) { hello(cl, m); return; }
    const role = cl.role;
    if (role === 'host' && m.t === 'create') {
        createRoom(m);
        cl.ws.send({ t: 'invites', ...room.invites });
        broadcast();
        return;
    }
    if (!room) return;
    const player = isPlayer(role);
    switch (m.t) {
        case 'move': if (player && typeof m.v === 'string' && m.v.length <= 4) play(role, m.v); break;
        case 'resign': if (player && room.started && !room.over) { const w = other(room.seats[role]); finish({ winner: w, result: `${w === 'B' ? 'Black' : 'White'} wins by resignation` }); } break;
        case 'undo-ask':
            if (player && room.started && room.moves.some(x => x.c === room.seats[role]) && !room.undoAsk) { room.undoAsk = role; broadcast(); }
            break;
        case 'undo-answer':
            if (player && room.undoAsk && room.undoAsk !== role) { const asker = room.undoAsk; if (m.ok === true) undo(asker); else { room.undoAsk = null; broadcast(); } }
            break;
        case 'undo-cancel': if (room.undoAsk === role) { room.undoAsk = null; broadcast(); } break;
        case 'teach': {
            if (role !== room.teacherRole || !room.started || room.over || typeof m.v !== 'string') break;
            const i = cur().fromVertex(m.v);
            if (i == null || i < 0 || cur().grid[i]) break;
            const at = room.teach.findIndex(s => s.v === m.v);
            if (at >= 0) room.teach.splice(at, 1);
            else if (room.teach.length < 12) room.teach.push({ v: m.v, c: toPlay() });
            broadcast();
            break;
        }
        case 'rematch': // same people, colours swapped
            if (role === 'host' && room.over) {
                const p0 = new Position(room.n);
                for (const v of room.setup) { const i = p0.fromVertex(v); if (i != null && i >= 0) p0.grid[i] = BLACK; }
                p0.toPlay = room.setup.length ? WHITE : BLACK;
                Object.assign(room, { moves: [], positions: [p0], over: null, scoring: false, teach: [], undoAsk: null,
                    clocks: { B: freshClock(room.time), W: freshClock(room.time) },
                    seats: Object.fromEntries(Object.entries(room.seats).map(([r, c]) => [r, other(c)])),
                    started: allSeated(), turnStart: Date.now() });
                room.analyses.clear();
                armFlag();
                broadcast();
            }
            break;
        case 'teach-clear': if (role === room.teacherRole) { room.teach = []; broadcast(); } break;
        case 'hint-request': // only the teacher asks for hints
            if (role === room.teacherRole && Number.isInteger(m.k) && m.k === room.moves.length) for (const c of clients) if (c.role === 'host') c.ws.send({ t: 'hint-request', k: m.k });
            break;
        case 'analysis':
            if (role === 'host' && Number.isInteger(m.k) && m.k >= 0 && m.k <= room.moves.length && m.data && typeof m.data === 'object') {
                const msg = { t: 'analysis', k: m.k, data: m.data, deep: !!m.deep };
                room.analyses.set(m.k, msg);
                for (const c of clients) if (c.role) c.ws.send(analysisFor(c.role, msg));
            }
            break;
        case 'result':
            if (role === 'host' && room.scoring && m.k === room.moves.length && typeof m.result === 'string' && m.result.length < 80) {
                finish({ winner: m.winner === 'B' || m.winner === 'W' ? m.winner : null, result: m.result, counted: true });
            }
            break;
    }
}

function hello(cl, m) {
    if (m.t !== 'hello') return;
    let role = null;
    if (same(m.seat, HOST_SECRET)) role = 'host';
    else if (room && typeof m.seat === 'string') role = Object.keys(room.secrets).find(r => same(m.seat, room.secrets[r] || '')) || null;
    if (!role && room && typeof m.join === 'string') {
        for (const r of Object.keys(room.invites)) {
            if (room.invites[r] && same(m.join, room.invites[r])) {
                room.invites[r] = null; // the link works once
                room.secrets[r] = token();
                room.joined[r] = true;
                role = r;
                cl.ws.send({ t: 'seat', secret: room.secrets[r] });
                if (isPlayer(r) && !room.started && allSeated()) { room.started = true; room.turnStart = Date.now(); armFlag(); }
                break;
            }
        }
        if (!role) { cl.ws.send({ t: 'denied', why: 'used' }); cl.ws.close(); return; }
    }
    if (!role) { cl.ws.send({ t: 'denied', why: room ? 'unknown' : 'noroom' }); cl.ws.close(); return; }
    for (const c of clients) if (c !== cl && c.role === role) { c.ws.send({ t: 'replaced' }); c.ws.close(); } // one device per seat
    cl.role = role;
    cl.ws.send({ t: 'welcome', role });
    if (room) {
        cl.ws.send(stateFor(role));
        for (const k of [room.moves.length - 1, room.moves.length]) { const a = room.analyses.get(k); if (a) cl.ws.send(analysisFor(role, a)); }
    }
    broadcast();
}

// ---------- start ----------
const server = http.createServer(serve);
server.on('upgrade', (req, sock) => {
    const key = req.headers['sec-websocket-key'];
    if (new URL(req.url, 'http://x').pathname !== '/ws' || !key || clients.size >= 8) { sock.destroy(); return; }
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const cl = { ws: new Socket(sock), role: null };
    clients.add(cl);
    cl.ws.onmessage = m => { try { handle(cl, m); } catch (e) { console.error(e); } };
    cl.ws.onclose = () => { clients.delete(cl); if (cl.role && room) broadcast(); };
    setTimeout(() => { if (!cl.role) cl.ws.close(); }, 10000);
});
setInterval(() => { for (const c of clients) c.ws.ping(); }, 25000);
server.listen(0, '127.0.0.1', () => { console.log('READY ' + server.address().port); });
process.stdin.on('end', () => process.exit(0)); // the app closed
process.stdin.resume();
