// Weiqi: the board, offline against KataGo (which plays like a human of the chosen rank).
// The online room (online.js), the free board (study.js) and going over a game (review.js) share the board, the panel and the drawing.
'use strict';

const LEVELS = [
    { p: 'rank_20k', name: '20 kyu', note: 'Just learned the rules' },
    { p: 'rank_17k', name: '17 kyu', note: 'Beginner' },
    { p: 'rank_15k', name: '15 kyu', note: 'Beginner' },
    { p: 'rank_12k', name: '12 kyu', note: 'Casual player' },
    { p: 'rank_10k', name: '10 kyu', note: 'Casual player' },
    { p: 'rank_8k', name: '8 kyu', note: 'Club player' },
    { p: 'rank_6k', name: '6 kyu', note: 'Club player' },
    { p: 'rank_4k', name: '4 kyu', note: 'Strong club player' },
    { p: 'rank_2k', name: '2 kyu', note: 'Strong club player' },
    { p: 'rank_1d', name: '1 dan', note: 'Amateur dan' },
    { p: 'rank_3d', name: '3 dan', note: 'Amateur dan' },
    { p: 'rank_5d', name: '5 dan', note: 'Strong amateur' },
    { p: 'rank_9d', name: '9 dan', note: 'Top amateur' },
    { p: null, name: 'KataGo', note: 'Full strength, beyond any human' },
];
// How many positions KataGo looks at: [after each move at a human level, at full strength, for a hint]
const VISITS = { 9: [300, 800, 1200], 13: [200, 500, 900], 19: [120, 400, 700] };
const PASS_VISITS = 60; // enough to know who'd be ahead after a pass
const MISTAKE = 3; // points lost before the board marks the better move
const HINT_SHARE = 0.6; // a hint shows every point worth at least this share of the best one
const REVIEW_HINTS = 5; // going over a game, only the first few

const DEFAULTS = {
    size: 9, human: 'B', handicap: 0, level: 2, panel: true, tab: 'game', // tab: 'game' or 'study'
    aids: { score: true, feedback: true, territory: false, best: false, coords: true },
    sound: { stones: true, music: true, nature: true, musicVol: 0.45, natureVol: 0.35 },
    study: { size: 19, stone: 'turns' }, // stone: 'turns', 'B' or 'W'
    review: { best: true },
    online: { size: 19, name: '', handicap: 0, time: { system: 'byoyomi', main: 10, periods: 5, period: 30, stones: 15, cperiod: 5, inc: 10 } },
};

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmt = x => Math.abs(x).toFixed(1).replace(/\.0$/, '');
const pts = x => `${fmt(x)} point${fmt(x) === '1' ? '' : 's'}`;
const colorName = c => (c === 'B' || c === BLACK ? 'Black' : 'White');
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function loadJSON(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function saveJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} }

const saved = loadJSON('weiqi.settings') || {};
const settings = {
    ...DEFAULTS, ...saved,
    aids: { ...DEFAULTS.aids, ...(saved.aids || {}) },
    sound: { ...DEFAULTS.sound, ...(saved.sound || {}) },
    study: { ...DEFAULTS.study, ...(saved.study || {}) },
    review: { ...DEFAULTS.review, ...(saved.review || {}) },
    online: { ...DEFAULTS.online, ...(saved.online || {}), time: { ...DEFAULTS.online.time, ...((saved.online || {}).time || {}) } },
};
if (settings.tab !== 'study') settings.tab = 'game';
const saveSettings = () => saveJSON('weiqi.settings', settings);

const eng = new Engine();
const view = new BoardView($('board'));

let mode = 'offline';   // 'offline', 'online', 'study' (the free board) or 'review' (going over a game)
let game = null;        // { n, komi, human, setup: [vertices], moves: [{c, v}], over }
let positions = [];     // positions[k]: the board after k moves
let analyses = [];      // analyses[k]: KataGo's view of positions[k]
let epoch = 0;          // bumps whenever the game is replaced or taken back
let botThinking = false;
let hintAt = -1;
let hintPending = -1;
let hintNext = '';      // a hint asked for while the other side thinks: the board it is for (see boardKey)
let flash = null;

const cur = () => positions[positions.length - 1];
const k = () => game.moves.length;
const humanColor = () => colorOf(game.human);
const twoPlayers = () => mode === 'offline' && eng.state === 'absent';
const isHumanTurn = () => mode === 'offline' && game && !game.over && !botThinking && (twoPlayers() || cur().toPlay === humanColor());
const engineReady = () => eng.state === 'ready';

// ---------- the game record ----------
function handicapPoints(n, h) {
    if (h < 2) return [];
    const lo = n < 13 ? 2 : 3, hi = n - 1 - lo, mid = (n - 1) / 2;
    const P = (x, y) => [x, y];
    const corners = [P(hi, lo), P(lo, hi), P(hi, hi), P(lo, lo)];
    let list;
    if (h <= 4) list = corners.slice(0, h);
    else if (h === 5) list = [...corners, P(mid, mid)];
    else if (h === 6) list = [...corners, P(lo, mid), P(hi, mid)];
    else if (h === 7) list = [...corners, P(lo, mid), P(hi, mid), P(mid, mid)];
    else if (h === 8) list = [...corners, P(lo, mid), P(hi, mid), P(mid, lo), P(mid, hi)];
    else list = [...corners, P(lo, mid), P(hi, mid), P(mid, lo), P(mid, hi), P(mid, mid)];
    return list.map(([x, y]) => LETTERS[x] + (n - y));
}

function rebuild() {
    const p0 = new Position(game.n);
    for (const v of game.setup) p0.grid[p0.fromVertex(v)] = BLACK;
    p0.toPlay = game.setup.length ? WHITE : BLACK;
    positions = [p0];
    for (const m of game.moves) {
        const r = cur().play(cur().fromVertex(m.v), colorOf(m.c));
        if (!r.pos) { game.moves = game.moves.slice(0, positions.length - 1); break; }
        positions.push(r.pos);
    }
}

const saveGame = () => { if (mode === 'offline') saveJSON('weiqi.game', game); };

function commit(c, i, r) {
    game.moves.push({ c, v: cur().toVertex(i) });
    positions.push(r.pos);
    if (i >= 0) { view.placed(i); Sound.stone((r.taken || []).length > 0); }
    if (r.taken && r.taken.length) view.removed(r.taken, -colorOf(c));
    saveGame();
}

// ---------- talking to KataGo ----------
function levelCommands() {
    const L = LEVELS[settings.level], v = VISITS[game ? game.n : 9] || VISITS[19];
    const playing = mode === 'offline' || (mode === 'online' && !!Online.ai);
    return L.p && playing
        ? [`kata-set-param humanSLChosenMoveProp 1.0`, `kata-set-param humanSLProfile ${L.p}`, `kata-set-param maxVisits ${v[0]}`]
        : [`kata-set-param humanSLChosenMoveProp 0`, `kata-set-param maxVisits ${playing ? v[1] : v[0]}`];
}

let engineMoves = null; // what KataGo holds: { key, moves }
async function syncEngine() {
    const cmds = [`boardsize ${game.n}`, 'clear_board', `komi ${game.komi}`, 'kata-set-rules chinese'];
    if (game.setup.length) cmds.push(`set_free_handicap ${game.setup.join(' ')}`);
    for (const m of game.moves) cmds.push(`play ${m.c} ${m.v}`);
    cmds.push(...levelCommands());
    engineMoves = null;
    await Promise.all(cmds.map(c => eng.cmd(c)));
    engineMoves = { key: gameKey(), moves: game.moves.length };
}
const gameKey = () => `${game.n}|${game.komi}|${game.setup.join(',')}`;

// One look at a position with KataGo's own full-strength judgement. The human level has to be off for it:
// with it on, KataGo orders the moves (and weighs who's ahead) by what a player of that rank would choose.
// The commands are queued together, so a move played meanwhile can't slip in between.
function look(color, visits, wide, n = game.n) {
    const set = c => eng.cmd(`kata-set-param ${c}`).catch(() => {});
    set('humanSLChosenMoveProp 0');
    if (visits) set(`maxVisits ${visits}`);
    if (wide) { set('wideRootNoise 0.04'); set('rootDesiredPerChildVisitsCoeff 2'); } // steadier numbers for the other points
    const search = eng.cmd(`kata-search_analyze ${color} ownership true rootInfo true`);
    if (wide) { set('wideRootNoise 0'); set('rootDesiredPerChildVisitsCoeff 0'); }
    levelCommands().forEach(c => eng.cmd(c).catch(() => {}));
    return search.then(text => parseAnalysis(text, n, color));
}

// Who would be ahead if the player to move passed: what a move is worth is counted from here
function passLook(at) {
    const tp = letterOf(positions[at].toPlay);
    return look(tp === 'B' ? 'W' : 'B', PASS_VISITS).then(a => a.leadB, () => null);
}

// The deepest look KataGo gives: used for hints, whatever the opponent's level
async function deepAnalyze(at) {
    const tp = letterOf(positions[at].toPlay), v = VISITS[game.n] || VISITS[19];
    const known = analyses[at] && analyses[at].passB;
    const search = look(tp, v[2], true), pass = known != null ? known : passLook(at);
    const a = await search;
    a.passB = await pass;
    a.deep = true;
    return a;
}

async function analyze(my) {
    if (!engineReady() || game.over) return;
    const at = k(), search = look(letterOf(cur().toPlay)), pass = passLook(at);
    try {
        const a = await search;
        if (my !== epoch) return; // positions[at] stays the same until an undo or a new game
        if (!(analyses[at] && analyses[at].deep)) analyses[at] = a;
        render();
        const passB = await pass;
        if (my !== epoch || passB == null || analyses[at].passB != null) return;
        analyses[at] = { ...analyses[at], passB };
        render();
    } catch (e) { engineError(e); }
}

async function botMove(my) {
    botThinking = true; render();
    const at = k(), c = letterOf(cur().toPlay), t0 = performance.now();
    let a;
    try {
        a = parseAnalysis(await eng.cmd(`kata-genmove_analyze ${c} ownership true rootInfo true`), game.n, c);
    } catch (e) { botThinking = false; engineError(e); return; }
    if (my !== epoch) return;
    analyses[at] = a;
    await sleep(Math.max(0, 420 - (performance.now() - t0)));
    if (my !== epoch) return;
    botThinking = false;
    const v = a.play || 'pass';
    if (/^resign$/i.test(v)) { finish({ result: `${colorName(game.human)} wins`, detail: 'KataGo resigned. Well played.' }); return; }
    const i = cur().fromVertex(v);
    const r = i == null ? null : cur().play(i);
    if (!r || !r.pos) { await resync(); return; }
    commit(c, i, r);
    if (i < 0 && lastTwoPassed()) { await countScore(my); return; }
    render();
    const judged = analyze(my);
    hintNow();
    await judged;
}

async function resync() {
    try { await syncEngine(); } catch (e) { engineError(e); }
    render();
    proceed(epoch);
}

// Picks up the game against KataGo where it was left
function resumeGame() {
    if (!engineReady()) return;
    const my = epoch;
    syncEngine().then(() => (my === epoch && !game.over && lastTwoPassed() ? countScore(my) : proceed(my))).catch(engineError);
}

function proceed(my) {
    if (my !== epoch || mode !== 'offline' || !game || game.over || !engineReady()) { render(); return; }
    if (cur().toPlay !== humanColor()) { if (!botThinking) botMove(my); } // a move played while the board was being laid out has its answer coming
    else analyze(my);
}

function engineError(e) {
    if (eng.state === 'failed') render();
    else console.warn(e);
}

eng.onState = s => {
    if (s === 'ready' && game) {
        const my = epoch;
        if (mode === 'offline') syncEngine().then(() => proceed(my)).catch(engineError);
        else if (mode === 'study') Study.lookSoon();
        else if (mode === 'review') Review.work();
        else Online.engineReady();
    }
    render();
};

// ---------- moves ----------
function boardClick(i) {
    if (mode === 'online') { Online.click(i); return; }
    if (mode === 'study') { Study.click(i); return; }
    humanPlay(i);
}

function humanPlay(i) {
    if (!isHumanTurn()) return;
    const c = twoPlayers() ? letterOf(cur().toPlay) : game.human;
    const r = cur().play(i, colorOf(c));
    if (r.error) { illegal(r.error); return; }
    hintAt = -1;
    commit(c, i, r);
    render();
    if (twoPlayers() || !engineReady()) return;
    const my = epoch;
    eng.cmd(`play ${c} ${game.moves[k() - 1].v}`).catch(engineError);
    botMove(my);
}

function illegal(why) {
    say(why === 'ko' ? 'Ko: play somewhere else first, then you can take back.' : why === 'suicide' ? 'That stone would have no liberties.' : '');
}

function lastTwoPassed() {
    const m = game.moves;
    return m.length >= 2 && m[m.length - 1].v === 'pass' && m[m.length - 2].v === 'pass';
}

function pass() {
    if (mode === 'online') { Online.pass(); return; }
    if (!isHumanTurn()) return;
    const c = twoPlayers() ? letterOf(cur().toPlay) : game.human;
    hintAt = -1;
    commit(c, -1, cur().play(-1, colorOf(c)));
    const my = epoch;
    if (lastTwoPassed()) { countScore(my); return; }
    render();
    if (twoPlayers() || !engineReady()) return;
    eng.cmd(`play ${c} pass`).catch(engineError);
    botMove(my);
}

async function finalScore() {
    const s = await eng.cmd('final_score');
    const m = s.match(/^([BW])\+([\d.]+)/);
    return m ? { winner: m[1], result: `${colorName(m[1])} wins by ${m[2]}` } : { winner: null, result: 'A draw' };
}

async function countScore(my) {
    if (!engineReady()) { finish({ result: 'Both passed', detail: 'Count the board together.' }); return; }
    try {
        const r = await finalScore();
        if (my !== epoch) return;
        finish({ result: r.result, detail: r.winner === game.human ? 'You win. Counted with Chinese rules.' : 'Counted with Chinese rules.' });
    } catch (e) { engineError(e); }
}

function resign() {
    if (mode === 'online') { Online.resign(); return; }
    if (mode !== 'offline' || !game || game.over) return;
    const winner = game.human === 'B' ? 'W' : 'B';
    finish({ result: `${colorName(winner)} wins`, detail: 'By resignation.', resigned: true });
}

function finish(over) {
    game.over = over;
    botThinking = false;
    saveGame();
    showOver(over.result, over.detail);
    render();
}

function showOver(result, detail) {
    $('overResult').textContent = result;
    $('overDetail').textContent = detail || '';
    $('over').hidden = false;
}

async function undo() {
    if (mode === 'online') { Online.undo(); return; }
    if (mode === 'study') { Study.undo(); return; }
    if (mode === 'review') { Review.step(-1); return; }
    if (!game || botThinking || twoPlayers() && !game.moves.length) return;
    if (game.over && game.over.resigned) { game.over = null; $('over').hidden = true; saveGame(); render(); proceed(epoch); return; }
    const hc = twoPlayers() ? null : game.human;
    let m = game.moves.length, mine = false;
    while (m > 0) {
        m--;
        if (!hc || game.moves[m].c === hc) mine = true;
        if (mine && (!hc || positions[m].toPlay === humanColor())) break;
    }
    if (!mine) return;
    const count = game.moves.length - m;
    epoch++;
    game.over = null; $('over').hidden = true;
    game.moves.splice(m); positions.splice(m + 1); analyses.length = Math.min(analyses.length, m + 1);
    hintAt = -1;
    saveGame(); render();
    if (engineReady()) {
        const my = epoch;
        try { for (let j = 0; j < count; j++) await eng.cmd('undo'); } catch (e) { engineError(e); return; }
        proceed(my);
    }
}

function newGame() {
    if (mode !== 'offline') return;
    epoch++;
    const s = settings, n = s.size;
    game = { n, komi: s.handicap >= 2 ? 0.5 : 7.5, human: s.human, setup: handicapPoints(n, s.handicap), moves: [], over: null };
    analyses = []; hintAt = -1; botThinking = false;
    $('over').hidden = true;
    rebuild(); saveGame();
    view.setup(n, s.aids.coords);
    render();
    if (engineReady()) { const my = epoch; syncEngine().then(() => proceed(my)).catch(engineError); }
}

// Back from the online room to the game on this Mac
function backToOffline() {
    mode = 'offline';
    epoch++;
    hintAt = -1; hintPending = -1; botThinking = false;
    $('over').hidden = true;
    const g = loadJSON('weiqi.game');
    if (g && g.n && Array.isArray(g.moves)) { game = g; analyses = []; rebuild(); view.setup(game.n, settings.aids.coords); render(); resumeGame(); }
    else newGame();
}

// ---------- hints ----------
// In a room, KataGo's suggestions go to the teachers and to whoever plays against it; two people play on their own
const onlinePlayer = () => mode === 'online' && !Online.help;
function hintVisible() {
    if (mode === 'review') return settings.review.best && Review.at < Review.length;
    if (!game || game.over) return false;
    if (mode === 'offline') return isHumanTurn() && !twoPlayers();
    if (mode === 'study') return true;
    return Online.started() && Online.help && (Online.teacher || Online.myTurn());
}

// Asked for while the computer thinks, the hint comes as soon as the turn does
const boardKey = at => `${epoch}.${at}`;
const nextTurn = () => k() + (letterOf(cur().toPlay) === viewerColor() ? 2 : 1); // my own move may still be on its way to the room
function hintLater() {
    const against = mode === 'offline' ? !twoPlayers() : mode === 'online' && Online.started() && Online.help && !Online.teacher;
    if (!against || !game || game.over) return;
    hintNext = boardKey(nextTurn());
    render();
}
function hintNow() {
    if (hintNext !== boardKey(k()) || !hintVisible()) return;
    hintNext = '';
    if (hintAt !== k()) hint();
}

function hint() {
    if (mode === 'review') { Review.toggleBest(); return; }
    if (!hintVisible()) { hintLater(); return; }
    const at = k(), known = analyses[at] && analyses[at].deep && analyses[at].passB != null;
    if (hintAt === at && hintPending === at && !view.layers.hints) { // still on its way: asking again doesn't call it off
        if (mode === 'online') Online.requestHint(at);
        return;
    }
    hintAt = hintAt === at ? -1 : at;
    render();
    if (hintAt === at && !known) {
        if (mode === 'online') { Online.requestHint(at); return; }
        if (!engineReady()) return;
        const my = epoch;
        hintPending = at; render();
        if (mode === 'study') Study.layOut();
        deepAnalyze(at).then(a => {
            if (my !== epoch) return;
            analyses[at] = a;
        }).catch(engineError).finally(() => { if (hintPending === at) hintPending = -1; render(); if (mode === 'study') Study.lookSoon(); });
    }
}

// The points that matter now, and how many points each one gains over passing (not playing there)
function hintPoints(a, pos) {
    if (!a.moves.length || a.moves[0].v === 'pass') return [];
    const s = pos.toPlay === BLACK ? 1 : -1, worth = m => s * (m.leadB - a.passB), best = worth(a.moves[0]);
    return a.moves
        // a single visit is only a first impression; and nothing is worth more than KataGo's first choice
        .filter((m, j) => m.v !== 'pass' && (j === 0 || m.visits > 1))
        .map((m, j) => ({ i: pos.fromVertex(m.v), gain: Math.min(worth(m), best), best: j === 0 }))
        .filter(h => h.i != null && pos.play(h.i).pos && h.gain >= Math.max(0.5, best * HINT_SHARE));
}

// ---------- feedback: how much the last move of a colour cost ----------
function feedbackFor(color) {
    const m = game.moves;
    let j = m.length - 1;
    if (color) while (j >= 0 && m[j].c !== color) j--;
    if (j < 0 || j < m.length - 2) return null;
    return moveCost(j, m, positions, analyses);
}
// Compares who was ahead before move j, with the best answer, and after it
function moveCost(j, m, boards, looks) {
    if (!m[j].c || m[j].v === 'pass') return null;
    if (boards[j + 1].toPlay === colorOf(m[j].c)) return null; // the same colour again (free board): nothing to compare
    const before = looks[j], after = looks[j + 1];
    if (!before || !after || before.leadB == null || after.leadB == null) return null;
    const s = m[j].c === 'B' ? 1 : -1;
    return { loss: Math.max(0, s * (before.leadB - after.leadB)), best: (before.moves[0] || {}).v, played: m[j].v, color: m[j].c, at: j };
}

function viewerColor() { // whose moves get feedback and whose lead is "yours"
    if (mode === 'online') return Online.myColor;
    if (mode === 'study') return null;
    if (mode === 'review') return game.human;
    return twoPlayers() ? null : game.human;
}

function feedbackHTML(f) {
    if (!f) return '';
    const who = viewerColor() && f.color === viewerColor() ? 'Your' : `${colorName(f.color)}'s`;
    const better = !onlinePlayer() && f.best && f.best !== f.played && f.best !== 'pass' ? ` Better was <strong>${esc(f.best)}</strong>.` : '';
    const mv = `<strong>${esc(f.played)}</strong>`;
    if (f.best === f.played) return ['good', `${who} ${mv} was KataGo's first choice.`];
    if (f.loss < 0.6) return ['good', `${who} ${mv}: a good move${mode === 'review' && f.loss >= 0.05 ? `, −${pts(f.loss)}` : ''}.`];
    if (f.loss < MISTAKE) return ['', `${who} ${mv}: a small slip, −${pts(f.loss)}.${better}`];
    if (f.loss < 7) return ['bad', `${who} ${mv}: a mistake, −${pts(f.loss)}.${better}`];
    return ['bad', `${who} ${mv}: a big mistake, −${pts(f.loss)}.${better}`];
}

// ---------- drawing the page ----------
function say(text) {
    flash = text ? { text, until: performance.now() + 2600 } : null;
    render();
    if (text) setTimeout(render, 2700);
}

function latestAnalysis() {
    for (let j = k(); j >= Math.max(0, k() - (mode === 'review' ? 0 : 1)); j--) if (analyses[j]) return analyses[j];
    return null;
}

function statusText() {
    if (flash && performance.now() < flash.until) return [flash.text, true];
    if (mode === 'online') return Online.statusText();
    if (eng.state === 'loading') return ['Setting out the stones…', true];
    if (eng.state === 'failed') {
        return /missing/.test(eng.failDetail || '')
            ? ['KataGo is not installed. In Terminal: brew install katago', true]
            : ['KataGo stopped. Press R to wake it up.', true];
    }
    if (!game) return ['', false];
    if (mode === 'study') return Study.statusText();
    if (mode === 'review') return Review.statusText();
    if (game.over) return [`${game.over.result}. ${game.over.detail}`, true];
    if (twoPlayers()) return [`${colorName(cur().toPlay)} to play · two players, one board`, false];
    if (botThinking) return ['KataGo is thinking…', false];
    const last = game.moves[k() - 1];
    if (last && last.v === 'pass' && last.c !== game.human) return [`${colorName(last.c)} passed. Pass too to end the game and count.`, true];
    return ['Your move', false];
}

function render() {
    document.body.classList.toggle('panel-open', settings.panel);
    document.body.classList.toggle('online', mode === 'online');
    document.body.classList.toggle('study', mode === 'study');
    document.body.classList.toggle('review', mode === 'review');
    document.body.classList.toggle('guest', !eng.native);
    document.body.classList.toggle('teacher', mode === 'online' && Online.teacher);
    document.body.classList.toggle('online-player', onlinePlayer());
    document.body.classList.toggle('with-computer', mode === 'online' && Online.isHost && !!Online.ai);
    document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === settings.tab));
    renderSoundPanel();
    if (mode === 'online') Online.renderPanel();
    Online.renderForm();
    if (!game) {
        const [st, loud] = statusText();
        $('status').textContent = st; $('status').classList.toggle('loud', loud);
        return;
    }
    const a = latestAnalysis(), pos = cur(), aids = settings.aids, at = k();

    // board
    const free = mode === 'study', again = mode === 'review';
    const showOwn = (aids.territory || game.over) && a && a.own;
    const hintsOn = hintVisible() && (aids.best || again || hintAt === at) && analyses[at] && analyses[at].passB != null;
    const hints = hintsOn ? Review.withPlayed(hintPoints(analyses[at], pos).slice(0, again ? REVIEW_HINTS : undefined)) : null;
    // going over a game, the words are about the move played from here, which the board shows among the best ones
    const fb = !aids.feedback ? null : again ? Review.cost() : feedbackFor(free ? null : viewerColor() || Online.student);
    const ring = !onlinePlayer() && fb && fb.loss >= MISTAKE && fb.best && fb.best !== fb.played && fb.best !== 'pass';
    const lastMove = game.moves[at - 1];
    const myTurn = mode === 'online' ? Online.myTurn() : isHumanTurn();
    const teaching = mode === 'online' && Online.teacher && Online.started() && !game.over;
    view.pos = pos;
    view.layers = {
        last: lastMove ? pos.fromVertex(lastMove.v) : -1,
        own: showOwn ? a.own : null,
        hints,
        mark: ring && !hints ? pos.fromVertex(fb.best) : -1,
        teach: free ? null : Online.teachStones(),
        ghostColor: teaching || free ? pos.toPlay : myTurn ? (twoPlayers() ? pos.toPlay : colorOf(viewerColor())) : 0,
        ghostTeach: teaching,
    };
    view.draw();

    // status line
    const nothing = !again && hints && !hints.length && hintAt === at && analyses[at].deep;
    const [st, loud] = nothing ? [`No move gains anything now.${free ? '' : ' You can pass.'}`, true] : statusText();
    const status = $('status');
    status.textContent = st;
    status.classList.toggle('loud', loud);
    $('thinking').classList.toggle('on', botThinking || eng.state === 'loading' || hintPending >= 0 || (mode === 'online' && Online.computerTurn()));

    // panel: now
    const turnChip = c => `<span class="chip ${c === 'B' || c === BLACK ? 'b' : 'w'}"></span>`;
    let turn;
    if (game.over) turn = `${turnChip(game.over.result.startsWith('Black') ? 'B' : 'W')}${esc(game.over.result)}`;
    else if (mode === 'online') turn = `${turnChip(pos.toPlay)}${Online.turnText()}`;
    else if (free) turn = `${turnChip(pos.toPlay)}${colorName(pos.toPlay)} next`;
    else if (again) turn = `${turnChip(pos.toPlay)}${viewerColor() && pos.toPlay === humanColor() ? 'Your move' : `${colorName(pos.toPlay)} to play`}`;
    else if (botThinking) turn = `${turnChip(game.human === 'B' ? 'W' : 'B')}KataGo is thinking`;
    else if (twoPlayers()) turn = `${turnChip(pos.toPlay)}${colorName(pos.toPlay)} to play`;
    else turn = `${turnChip(game.human)}Your move`;
    $('turn').innerHTML = `${turn}<span class="movenum">${free ? `${Study.stones()} stone${Study.stones() === 1 ? '' : 's'}` : again && game.over ? `${at} moves` : `Move ${at + 1}`}</span>`;
    $('caps').innerHTML = `Captures<span><i class="chip b"></i>${pos.caps[BLACK]}</span><span><i class="chip w"></i>${pos.caps[WHITE]}</span>`;

    const leadOK = aids.score && a && a.leadB != null && !twoPlayers();
    $('leadBox').hidden = !leadOK;
    if (leadOK) {
        // the bar follows the score: Black's share grows with Black's lead
        const scale = game.n === 9 ? 10 : game.n === 13 ? 16 : 24;
        $('barFill').style.width = ((0.5 + 0.5 * Math.tanh(a.leadB / scale)) * 100).toFixed(1) + '%';
        const vc = viewerColor();
        if (!vc) $('leadText').textContent = Math.abs(a.leadB) < 0.5 ? 'An even game' : `${a.leadB > 0 ? 'Black' : 'White'} leads by ${pts(a.leadB)}`;
        else {
            const mine = (vc === 'B' ? 1 : -1) * a.leadB;
            const them = again ? colorName(-colorOf(vc)) : mode === 'online' && !Online.ai ? 'Your opponent' : 'KataGo';
            $('leadText').textContent = Math.abs(mine) < 0.5 ? 'An even game' : mine > 0 ? `You lead by ${pts(mine)}` : `${them} leads by ${pts(mine)}`;
        }
    }
    const f = aids.feedback && !twoPlayers() ? feedbackHTML(fb) : '';
    $('feedback').className = 'feedback ' + (f ? f[0] : '');
    $('feedback').innerHTML = f ? f[1] : '';

    Review.renderPanel();
    $('reviewBtn').hidden = !Review.ready();

    // panel: buttons
    const giveUp = $('resignBtn');
    if (mode !== 'online' && !giveUp.classList.contains('armed')) giveUp.textContent = free ? 'Clear' : 'Resign';
    if (mode === 'online') Online.renderButtons();
    else if (free) { $('hintBtn').disabled = !engineReady(); $('undoBtn').textContent = 'Undo'; Study.renderPanel(); }
    else {
        $('hintBtn').disabled = !hintVisible() || !engineReady();
        $('undoBtn').disabled = botThinking || !game.moves.length && !(game.over && game.over.resigned);
        $('undoBtn').textContent = 'Undo';
        $('passBtn').disabled = !isHumanTurn();
        $('resignBtn').disabled = !!game.over || twoPlayers();
    }
    $('hintBtn').classList.toggle('on', hintAt === at && !aids.best);
    $('hintBtn').textContent = hintPending === at || hintNext === boardKey(nextTurn()) ? 'Hint…' : 'Hint';

    // panel: settings
    const L = LEVELS[settings.level];
    $('level').value = settings.level;
    $('levelName').textContent = L.name;
    $('levelNote').textContent = L.note;
    document.querySelectorAll('[data-aid]').forEach(el => { el.checked = !!aids[el.dataset.aid]; });
    document.querySelectorAll('.seg[data-setting]').forEach(seg => {
        seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', String(settings[seg.dataset.setting]) === b.dataset.v));
    });
    $('handicapNote').textContent = settings.handicap >= 2
        ? `Black starts with ${settings.handicap} stones; White gets 0.5 komi.`
        : 'Black plays first; White gets 7.5 komi. Chinese rules.';
}

// ---------- sound panel ----------
function renderSoundPanel() {
    const S = settings.sound;
    document.querySelectorAll('[data-sound]').forEach(el => { el.checked = !!S[el.dataset.sound]; });
    $('musicVol').value = Math.round(S.musicVol * 100);
    $('natureVol').value = Math.round(S.natureVol * 100);
    $('musicVol').disabled = !S.music; $('natureVol').disabled = !S.nature;
    const t = Sound.current();
    $('nowPlaying').innerHTML = S.music && t ? `<span class="zh">${esc(t.zh)}</span> ${esc(t.title)}` : '';
    $('nextTrack').disabled = !S.music;
}

function soundChanged() { saveSettings(); renderSoundPanel(); }

// ---------- controls ----------
function disarm(btn) {
    if (!btn.classList.contains('armed')) return;
    btn.classList.remove('armed'); btn.textContent = btn.dataset.label; clearTimeout(btn._t);
}
function arm(btn, label, action) {
    if (btn.classList.contains('armed')) { btn.classList.remove('armed'); btn.textContent = btn.dataset.label; clearTimeout(btn._t); action(); return; }
    btn.dataset.label = btn.textContent;
    btn.classList.add('armed'); btn.textContent = label;
    btn._t = setTimeout(() => { btn.classList.remove('armed'); btn.textContent = btn.dataset.label; }, 2600);
}

view.onPlay = boardClick;
$('hintBtn').onclick = hint;
$('undoBtn').onclick = undo;
$('passBtn').onclick = pass;
$('resignBtn').onclick = e => { if (mode === 'study') Study.clear(); else if (mode === 'online' && Online.teacher) Online.clearTeach(); else arm(e.currentTarget, 'Sure?', resign); };
$('newBtn').onclick = e => {
    const playing = game && game.moves.length && !game.over;
    playing ? arm(e.currentTarget, 'This ends the game. Again?', newGame) : newGame();
};
$('overNew').onclick = () => { if (mode === 'online') Online.rematch(); else newGame(); };
$('overLook').onclick = () => { $('over').hidden = true; };
$('panelToggle').onclick = () => togglePanel();
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
    if (mode === 'online') return;
    openTab(b.dataset.tab);
});

function openTab(tab) {
    settings.tab = tab; saveSettings();
    if (tab === 'study') Study.open(); else Study.close();
    render();
}

$('level').oninput = e => {
    settings.level = +e.target.value; saveSettings(); render();
    if (engineReady() && mode !== 'study') levelCommands().forEach(c => eng.cmd(c).catch(engineError));
};
document.querySelectorAll('[data-aid]').forEach(el => el.onchange = () => {
    settings.aids[el.dataset.aid] = el.checked; saveSettings();
    if (el.dataset.aid === 'coords' && game) view.setup(game.n, el.checked);
    render();
    if (mode === 'study') Study.lookSoon();
});
document.querySelectorAll('.seg[data-setting]').forEach(seg => seg.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const key = seg.dataset.setting;
    settings[key] = key === 'human' ? b.dataset.v : +b.dataset.v;
    saveSettings(); render();
}));
document.querySelectorAll('[data-sound]').forEach(el => el.onchange = () => { settings.sound[el.dataset.sound] = el.checked; Sound.set(el.dataset.sound, el.checked); soundChanged(); });
$('musicVol').oninput = e => { settings.sound.musicVol = e.target.value / 100; Sound.set('musicVol', settings.sound.musicVol); saveSettings(); };
$('natureVol').oninput = e => { settings.sound.natureVol = e.target.value / 100; Sound.set('natureVol', settings.sound.natureVol); saveSettings(); };
$('nextTrack').onclick = () => Sound.next();

function togglePanel(open = !settings.panel) { settings.panel = open; saveSettings(); render(); }

function toggleAllSound() {
    const S = settings.sound, on = S.music || S.nature;
    if (on) { settings._soundWas = { music: S.music, nature: S.nature }; S.music = false; S.nature = false; }
    else { const w = settings._soundWas || { music: true, nature: true }; S.music = w.music; S.nature = w.nature; }
    Sound.set('music', S.music); Sound.set('nature', S.nature); soundChanged();
    say(on ? 'Music and nature off (M to bring them back)' : 'Music and nature on');
}

document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
    const key = e.key.toLowerCase();
    if (key === 's' || key === 'escape') { if (!$('over').hidden && key === 'escape') $('over').hidden = true; else togglePanel(); }
    else if (key === 'h') { if (!e.repeat) hint(); } // held down, it would turn on and off
    else if (key === 'u') undo();
    else if (key === 'p' && !e.repeat) pass();
    else if (key === 't') { settings.aids.territory = !settings.aids.territory; saveSettings(); render(); if (mode === 'study') Study.lookSoon(); }
    else if (key === 'm') toggleAllSound();
    else if (key === 'n' && settings.sound.music) Sound.next();
    else if (mode === 'study' && 'abw'.includes(key)) Study.setStone(key === 'a' ? 'turns' : key.toUpperCase());
    else if (key === 'r' && eng.state === 'failed') eng.start().catch(() => {});
    else return;
    e.preventDefault();
});

// Called from the Mac menu bar
window.app = {
    command(name) {
        if (name === 'undo') undo();
        else if (name === 'settings') togglePanel();
        else if (name === 'hint') hint();
        else if (name === 'pass') pass();
        else if (name === 'mute') toggleAllSound();
        else if (name === 'back') Review.step(-1);
        else if (name === 'forward') Review.step(1);
        else if (name === 'new') {
            Review.close();
            if (mode === 'online') return;
            openTab('game');
            togglePanel(true);
            const ng = $('newgame'); ng.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            ng.classList.remove('flash'); void ng.offsetWidth; ng.classList.add('flash');
        }
    },
    openFile(name, base64) { Review.openFile(name, Uint8Array.from(atob(base64), c => c.charCodeAt(0))); },
};

// ---------- start ----------
const origFail = eng.fail.bind(eng);
eng.fail = why => { eng.failDetail = why; origFail(why); };

// Runs once every script has loaded (online.js comes after this file)
document.addEventListener('DOMContentLoaded', () => {
    Sound.init(window.__quiet ? { ...settings.sound, stones: false, music: false, nature: false } : settings.sound, renderSoundPanel);
    document.fonts.ready.then(() => { view.static = null; view.draw(); });

    if (eng.native) {
        game = loadJSON('weiqi.game');
        if (game && game.n && Array.isArray(game.moves)) {
            rebuild();
            view.setup(game.n, settings.aids.coords);
            if (game.over) showOver(game.over.result, game.over.detail);
            render();
        } else {
            newGame();
        }
        if (settings.tab === 'study') Study.open();
        eng.start().catch(() => {});
    } else {
        Online.startGuest();
    }
});
