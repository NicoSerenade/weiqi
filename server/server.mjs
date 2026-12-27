// Weiqi room server. Runs inside the Mac app only while a room is open, listening on this Mac alone
// (127.0.0.1). Friends reach it through a temporary Cloudflare tunnel address.
// One room at a time, and it stays open from game to game. Each link lets one person in, once; inside, everyone
// chooses to play Black, to play White, or to be a teacher, and can change at any time.
// KataGo can sit in a seat too ('ai'): the host's Mac thinks for it and sends its moves. The room opens on the game the
// host was playing alone, with KataGo in its seat.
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
const clients = new Set(); // { ws, id }
const ONLINE = id => id === 'ai' || [...clients].some(c => c.id === id);
const MAX_PEOPLE = 7; // two players and five teachers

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

// The clock runs from the first move on, while both seats are taken; if a player leaves the seat, it waits
const seated = () => !!(room.seats.B && room.seats.W);
const running = () => seated() && room.moves.length > 0 && !room.over && !room.scoring;
const elapsed = () => (room.turnStart == null ? room.held : Date.now() - room.turnStart);
function reclock(fresh) {
    if (fresh) { room.held = 0; room.turnStart = null; }
    if (running()) { if (room.turnStart == null) { room.turnStart = Date.now() - room.held; room.held = 0; } }
    else if (room.turnStart != null) { room.held = Date.now() - room.turnStart; room.turnStart = null; }
    armFlag();
}

let flagTimer = null;
function armFlag() {
    clearTimeout(flagTimer);
    if (!room || !running() || room.time.system === 'none') return;
    const c = toPlay();
    flagTimer = setTimeout(() => {
        if (!room || !running() || toPlay() !== c) return;
        if (msToFlag(c, elapsed()) <= 0) finish({ winner: other(c), result: `${other(c) === 'B' ? 'Black' : 'White'} wins on time` });
        else armFlag();
    }, Math.max(20, Math.min(msToFlag(c, elapsed()) + 30, 2 ** 31 - 1)));
}

function cur() { return room.positions[room.positions.length - 1]; }
function toPlay() { return cur().toPlay === BLACK ? 'B' : 'W'; }

function startPosition(n, setup) {
    const p0 = new Position(n);
    for (const v of setup) { const i = p0.fromVertex(v); if (i != null && i >= 0) p0.grid[i] = BLACK; }
    p0.toPlay = setup.length ? WHITE : BLACK;
    return p0;
}
const cleanSetup = s => (Array.isArray(s) ? s.filter(v => typeof v === 'string' && v.length <= 3).slice(0, 9) : []);

function newBoard(opts) {
    const n = [9, 13, 19].includes(opts.n) ? opts.n : 9;
    const handicap = Number.isInteger(opts.handicap) && opts.handicap >= 2 && opts.handicap <= 9 ? opts.handicap : 0;
    return { n, setup: cleanSetup(opts.setup), komi: handicap ? 0.5 : 7.5, time: cleanTime(opts.time) };
}

// A new game for the same people, in the same seats
function startGame(board) {
    Object.assign(room, board, { moves: [], positions: [startPosition(board.n, board.setup)], over: null, scoring: false, teach: [], undoAsk: null,
        clocks: { B: freshClock(board.time), W: freshClock(board.time) } });
    room.analyses.clear(); room.looks.clear();
    room.rev++; room.number++;
    reclock(true);
}

// Plays a list of moves from the start, as far as they follow the rules
function replay(start, list) {
    const moves = [], positions = [start];
    for (const x of Array.isArray(list) ? list.slice(0, 2000) : []) {
        if (!x || typeof x.v !== 'string' || (x.c !== 'B' && x.c !== 'W')) break;
        const p = positions[positions.length - 1], i = p.fromVertex(x.v);
        const r = i == null ? {} : p.play(i, colorOf(x.c));
        if (!r.pos) break;
        moves.push({ c: x.c, v: i < 0 ? 'pass' : p.toVertex(i) }); positions.push(r.pos);
    }
    return { moves, positions };
}
const bothPassed = m => m.length >= 2 && m[m.length - 1].v === 'pass' && m[m.length - 2].v === 'pass';

function createRoom(opts) {
    const hc = opts.hostColor === 'W' ? 'W' : 'B', o = opts.over;
    clearTimeout(flagTimer);
    room = {
        seats: { [hc]: 'host', [other(hc)]: 'ai' }, rev: 0, number: 0,
        members: new Map(), guests: 0, invites: new Set(), analyses: new Map(), looks: new Map(), held: 0, turnStart: null,
    };
    room.members.set('host', { id: 'host', name: '', teaching: false, secret: null });
    startGame({ n: [9, 13, 19].includes(opts.n) ? opts.n : 9, setup: cleanSetup(opts.setup), komi: opts.komi === 0.5 ? 0.5 : 7.5, time: cleanTime(opts.time) });
    Object.assign(room, replay(room.positions[0], opts.moves));
    if (o && typeof o.result === 'string') room.over = { winner: null, result: o.result.slice(0, 80), counted: o.counted === true };
    else room.scoring = bothPassed(room.moves);
    reclock(true);
    for (const c of [...clients]) if (c.id && c.id !== 'host') { c.ws.send({ t: 'closed' }); c.ws.close(); }
}

const colorOfMember = id => (room.seats.B === id ? 'B' : room.seats.W === id ? 'W' : null);
// Who gets KataGo's help: the teachers, and whoever plays against KataGo. Between two people, no player does.
const helped = id => isTeacher(id) || !!(colorOfMember(id) && colorOfMember('ai'));
const isTeacher = id => !colorOfMember(id) && !!(room.members.get(id) || {}).teaching;
const nameOf = id => {
    if (id === 'ai') return 'KataGo';
    const m = room.members.get(id);
    return m ? m.name || (id === 'host' ? 'Host' : `Guest ${m.number}`) : '';
};

// Black, White or teacher. A seat can be taken when nobody has it, its player is not connected, or KataGo sits there.
function setRole(id, want) {
    const m = room.members.get(id);
    if (!m || !['B', 'W', 'T'].includes(want)) return;
    const had = colorOfMember(id);
    if (want === had || (want === 'T' && isTeacher(id))) return;
    const there = want === 'T' ? null : room.seats[want];
    if (there && there !== 'ai' && ONLINE(there)) return;
    if (had) room.seats[had] = null;
    if (want === 'T') m.teaching = true;
    else {
        const was = room.members.get(there);
        if (was) was.teaching = false; // they choose again when they come back
        if (there === 'ai' && had) room.seats[had] = 'ai'; // changing sides with KataGo
        room.seats[want] = id; m.teaching = false;
    }
    seatsChanged();
}

// The host seats KataGo at a free colour, or takes it away (want: null)
function seatComputer(want) {
    const had = colorOfMember('ai');
    if (want === had || (want && room.seats[want] && ONLINE(room.seats[want]))) return;
    if (had) room.seats[had] = null;
    if (want) {
        const was = room.members.get(room.seats[want]);
        if (was) was.teaching = false;
        room.seats[want] = 'ai';
    }
    seatsChanged();
}

function seatsChanged() {
    room.undoAsk = null;
    reclock();
    broadcast();
    for (const c of clients) if (c.id) sendLooks(c); // who may see KataGo's moves can be different now
}

function stateFor(id) {
    const seat = c => { const s = room.seats[c]; return s ? { id: s, name: nameOf(s), online: ONLINE(s) } : null; };
    const role = m => colorOfMember(m) || (isTeacher(m) ? 'T' : null);
    return {
        t: 'state',
        you: { id, role: role(id), color: colorOfMember(id), teacher: isTeacher(id), help: helped(id) },
        game: { n: room.n, komi: room.komi, setup: room.setup, moves: room.moves, over: room.over },
        time: room.time, clocks: room.clocks, started: seated(), scoring: room.scoring, ai: colorOfMember('ai'), rev: room.rev, number: room.number,
        running: running() ? toPlay() : null, turn: toPlay(), elapsed: elapsed(),
        seats: { B: seat('B'), W: seat('W') },
        people: [...room.members.keys()].map(m => ({ id: m, name: nameOf(m), role: role(m), online: ONLINE(m) })),
        max: MAX_PEOPLE, teach: room.teach, undoAsk: room.undoAsk,
    };
}

// KataGo's suggested moves go only to those it helps (and the host, whose Mac computed them);
// everyone else gets the score and the territory without them
function analysisFor(id, msg) {
    if (id === 'host' || helped(id)) return msg;
    return { ...msg, data: { ...msg.data, moves: [], passB: null } };
}
function sendLooks(cl) {
    for (const k of [room.moves.length - 2, room.moves.length - 1, room.moves.length]) { const a = room.analyses.get(k); if (a) cl.ws.send(analysisFor(cl.id, a)); }
}

function broadcast() { if (room) for (const c of clients) if (c.id) c.ws.send(stateFor(c.id)); }

function finish(over) {
    room.over = { ...over, players: { ...room.seats } }; room.scoring = false; room.undoAsk = null;
    reclock();
    broadcast();
}

function play(c, v) {
    if (!seated() || room.over || room.scoring || toPlay() !== c) return;
    const p = cur(), i = v === 'pass' ? -1 : p.fromVertex(v);
    if (i == null) return;
    const r = p.play(i, colorOf(c));
    if (!r.pos) return;
    if (!charge(c, elapsed())) { finish({ winner: other(c), result: `${other(c) === 'B' ? 'Black' : 'White'} wins on time` }); return; }
    room.moves.push({ c, v: i < 0 ? 'pass' : p.toVertex(i) });
    room.positions.push(r.pos);
    room.teach = []; room.undoAsk = null;
    if (bothPassed(room.moves)) room.scoring = true;
    reclock(true);
    broadcast();
}

function undo(c) { // takes back the asker's last move (and the reply after it, if any)
    let m = room.moves.length;
    while (m > 0) { m--; if (room.moves[m].c === c) break; }
    if (!room.moves.length || room.moves[m].c !== c) return;
    room.moves.splice(m); room.positions.splice(m + 1);
    for (const key of [...room.analyses.keys()]) if (key > m) room.analyses.delete(key);
    room.over = null; room.scoring = false; room.teach = []; room.undoAsk = null; room.rev++; room.looks.clear();
    reclock(true);
    broadcast();
}

const cleanName = s => (typeof s === 'string' ? s.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 20) : '');

function handle(cl, m) {
    if (m.t === 'ping') { cl.ws.send({ t: 'pong' }); return; }
    if (!cl.id) { hello(cl, m); return; }
    const id = cl.id, host = id === 'host';
    if (host && m.t === 'create') { createRoom(m); broadcast(); return; }
    if (!room) return;
    const color = colorOfMember(id), teacher = isTeacher(id);
    switch (m.t) {
        case 'ai-seat': if (host) seatComputer(m.role === 'B' || m.role === 'W' ? m.role : null); break;
        case 'ai-move': { // the host's Mac answers for KataGo; an answer to a board that has changed since doesn't count
            const c = toPlay();
            if (!host || room.seats[c] !== 'ai' || m.rev !== room.rev || m.k !== room.moves.length || !seated() || room.over || room.scoring) break;
            if (m.v === 'resign') finish({ winner: other(c), result: `${other(c) === 'B' ? 'Black' : 'White'} wins by resignation` });
            else if (typeof m.v === 'string' && m.v.length <= 4) play(c, m.v);
            break;
        }
        case 'invite': // a new link for one more person
            if (host) {
                const t = token();
                room.invites.add(t);
                if (room.invites.size > 40) room.invites.delete(room.invites.values().next().value);
                cl.ws.send({ t: 'invite', token: t });
            }
            break;
        case 'role': setRole(id, m.role); break;
        case 'name': room.members.get(id).name = cleanName(m.name); broadcast(); break;
        case 'move': if (color && typeof m.v === 'string' && m.v.length <= 4) play(color, m.v); break;
        case 'resign': if (color && seated() && !room.over) finish({ winner: other(color), result: `${other(color) === 'B' ? 'Black' : 'White'} wins by resignation` }); break;
        case 'undo-ask':
            if (!color || !seated() || room.undoAsk || !room.moves.some(x => x.c === color)) break;
            if (room.seats[other(color)] === 'ai') undo(color); // KataGo never minds
            else { room.undoAsk = color; broadcast(); }
            break;
        case 'undo-answer':
            if (color && room.undoAsk && room.undoAsk !== color) { if (m.ok === true) undo(room.undoAsk); else { room.undoAsk = null; broadcast(); } }
            break;
        case 'undo-cancel': if (color && room.undoAsk === color) { room.undoAsk = null; broadcast(); } break;
        case 'teach': {
            if (!teacher || !seated() || room.over || typeof m.v !== 'string') break;
            const i = cur().fromVertex(m.v);
            if (i == null || i < 0 || cur().grid[i]) break;
            const v = cur().toVertex(i), at = room.teach.findIndex(s => s.v === v);
            if (at >= 0) room.teach.splice(at, 1);
            else if (room.teach.length < 30) room.teach.push({ v, c: toPlay() });
            broadcast();
            break;
        }
        case 'teach-clear': if (teacher) { room.teach = []; broadcast(); } break;
        case 'new-game': if (host) { startGame(newBoard(m)); broadcast(); } break;
        case 'rematch': // same board, colours swapped
            if (host && room.over) {
                room.seats = { B: room.seats.W, W: room.seats.B };
                startGame({ n: room.n, setup: room.setup, komi: room.komi, time: room.time });
                broadcast();
            }
            break;
        case 'hint-request':
            if (helped(id) && Number.isInteger(m.k) && m.k === room.moves.length) for (const c of clients) if (c.id === 'host') c.ws.send({ t: 'hint-request', k: m.k });
            break;
        case 'analysis':
            if (host && Number.isInteger(m.k) && m.k >= 0 && m.k <= room.moves.length && m.data && typeof m.data === 'object') {
                const msg = { t: 'analysis', k: m.k, data: m.data, deep: !!m.deep };
                room.analyses.set(m.k, msg);
                for (const c of clients) if (c.id) c.ws.send(analysisFor(c.id, msg));
            }
            break;
        // Going over a finished game: anyone may ask what KataGo thinks of any position of it, and the host's Mac answers.
        // While a game is being played nothing gets through here.
        case 'review-ask':
            if (room.over && Number.isInteger(m.k) && m.k >= 0 && m.k <= room.moves.length) {
                const known = room.looks.get(m.k);
                if (known) cl.ws.send(known);
                else for (const c of clients) if (c.id === 'host') c.ws.send({ t: 'review-ask', k: m.k, number: room.number });
            }
            break;
        case 'review-look':
            if (host && room.over && m.number === room.number && Number.isInteger(m.k) && m.k >= 0 && m.k <= room.moves.length && m.data && typeof m.data === 'object') {
                const msg = { t: 'review-look', k: m.k, number: m.number, data: m.data };
                room.looks.set(m.k, msg);
                for (const c of clients) if (c.id && c.id !== 'host') c.ws.send(msg);
            }
            break;
        case 'result':
            if (host && room.scoring && m.k === room.moves.length && typeof m.result === 'string' && m.result.length < 80) {
                finish({ winner: m.winner === 'B' || m.winner === 'W' ? m.winner : null, result: m.result, counted: true });
            }
            break;
    }
}

function hello(cl, m) {
    if (m.t !== 'hello') return;
    const deny = why => { cl.ws.send({ t: 'denied', why }); cl.ws.close(); };
    let id = null;
    if (same(m.seat, HOST_SECRET)) id = 'host';
    else if (!room) { deny('noroom'); return; }
    else if (typeof m.join === 'string' && room.invites.has(m.join)) {
        if (room.members.size >= MAX_PEOPLE) { // someone who left and isn't playing gives up their place
            const gone = [...room.members.keys()].find(x => x !== 'host' && !ONLINE(x) && !colorOfMember(x));
            if (!gone) { deny('full'); return; } // the link still works later
            room.members.delete(gone);
        }
        room.invites.delete(m.join); // the link works once
        const number = ++room.guests + 1, secret = token();
        id = `guest${number}`;
        room.members.set(id, { id, number, name: '', teaching: false, secret });
        cl.ws.send({ t: 'seat', secret });
    } else if (typeof m.seat === 'string') id = [...room.members.values()].reduce((a, x) => (x.secret && same(m.seat, x.secret) ? x.id : a), null);
    if (!id) { deny(typeof m.join === 'string' ? 'used' : 'unknown'); return; }
    for (const c of [...clients]) if (c !== cl && c.id === id) { c.ws.send({ t: 'replaced' }); c.ws.close(); } // one device per person
    cl.id = id;
    cl.ws.send({ t: 'welcome' });
    if (room) { cl.ws.send(stateFor(id)); sendLooks(cl); }
    broadcast();
}

// ---------- start ----------
const server = http.createServer(serve);
server.on('upgrade', (req, sock) => {
    const key = req.headers['sec-websocket-key'];
    if (new URL(req.url, 'http://x').pathname !== '/ws' || !key || clients.size >= 20) { sock.destroy(); return; }
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const cl = { ws: new Socket(sock), id: null };
    clients.add(cl);
    cl.ws.onmessage = m => { try { handle(cl, m); } catch (e) { console.error(e); } };
    cl.ws.onclose = () => { clients.delete(cl); if (cl.id && room) broadcast(); };
    setTimeout(() => { if (!cl.id) cl.ws.close(); }, 10000);
});
setInterval(() => { for (const c of clients) c.ws.ping(); }, 25000);
server.listen(0, '127.0.0.1', () => { console.log('READY ' + server.address().port); });
process.stdin.on('end', () => process.exit(0)); // the app closed
process.stdin.resume();
