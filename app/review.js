// Going over a finished game, move by move: the one just played (alone or in a room), or one from a file.
// At every stop the board shows the best moves for whoever plays next, and the one that was really played.
// The game it was opened from waits underneath, untouched, and nothing here is saved over it.
'use strict';

const Review = (() => {
    let rec = null;     // the whole game, see record.js: rec.positions[j] is the board after j moves
    let looks = [];     // looks[j]: KataGo's view of rec.positions[j]
    let at = 0;         // how many moves are on the board
    let parked = null;  // what was open before
    let busy = false, timer = 0;
    const kept = new Map(); // what KataGo saw of the last games, so that coming back to one doesn't start from nothing

    const active = () => mode === 'review';
    const last = () => rec.positions.length - 1;
    const inRoom = () => active() && parked.mode === 'online';
    const keyOf = r => JSON.stringify([r.n, r.komi, r.rules, r.setup, r.white, r.first, r.moves]);

    // ---------- opening and closing ----------
    function start(record, note) {
        if (mode === 'study') openTab('game');
        if (active()) close(true);
        if (mode === 'online' && !(game && game.over)) return;
        parked = { mode, game, positions, analyses };
        rec = record;
        looks = looksOf(rec);
        epoch++; hintAt = -1; hintPending = -1; botThinking = false; engineMoves = null;
        disarm($('resignBtn')); disarm($('newBtn'));
        $('over').hidden = true;
        mode = 'review';
        at = last();
        view.anim = [];
        put();
        view.setup(rec.n, settings.aids.coords);
        if (note) say(note); else render();
        work();
    }

    function looksOf(r) {
        const key = keyOf(r);
        const was = kept.get(key) || [];
        kept.delete(key); kept.set(key, was);
        if (kept.size > 4) kept.delete(kept.keys().next().value);
        return was;
    }

    // The game on the board, once it's over
    const ready = () => !!(game && game.over && game.moves.length && (mode === 'offline' || mode === 'online'));
    function recordNow() {
        const people = mode === 'online' ? Online.players() : null, foe = `KataGo (${LEVELS[settings.level].name})`;
        const mine = people ? people.mine : twoPlayers() ? null : game.human;
        return {
            n: game.n, komi: game.komi, rules: 'chinese', setup: game.setup.slice(), white: [], first: game.setup.length ? 'W' : 'B',
            moves: game.moves.map(m => ({ ...m })), positions: positions.slice(), over: { ...game.over }, human: mine,
            names: people ? people.names : { B: mine === 'B' ? 'You' : foe, W: mine === 'W' ? 'You' : foe }, date: today(),
        };
    }
    const today = () => { const d = new Date(), two = x => String(x).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
    function open() { if (ready()) start(recordNow()); }

    // Back to whatever was there before
    function close(quiet) {
        if (!active()) return;
        clearTimeout(timer);
        epoch++; engineMoves = null; hintAt = -1; hintPending = -1; botThinking = false;
        ({ mode, game, positions, analyses } = parked);
        parked = null; rec = null; looks = [];
        view.anim = [];
        view.setup(game.n, settings.aids.coords);
        if (quiet) return;
        render();
        if (mode === 'offline') resumeGame();
    }

    // ---------- moving through the game ----------
    function put() { // the shared drawing sees a game that has come this far
        game = { n: rec.n, komi: rec.komi, human: rec.human, setup: rec.setup, moves: rec.moves.slice(0, at), over: at === last() ? rec.over : null };
        positions = rec.positions.slice(0, at + 1);
        analyses = looks;
    }

    function go(to) {
        if (!active()) return;
        to = Math.max(0, Math.min(last(), to));
        if (to === at) return;
        const step = to - at, m = rec.moves[Math.min(at, to)], i = rec.positions[0].fromVertex(m.v), before = rec.positions[at];
        at = to;
        view.anim = [];
        if (step === 1 && i >= 0) {
            const r = before.play(i, colorOf(m.c));
            view.placed(i); Sound.stone((r.taken || []).length > 0);
            if (r.taken && r.taken.length) view.removed(r.taken, -colorOf(m.c));
        } else if (step === -1 && i >= 0) view.removed([i], colorOf(m.c));
        put(); render(); work();
    }
    const step = d => go(at + d);

    // ---------- KataGo reads the game ----------
    // Lays out the board after j moves. Queued without waiting, so the search that follows always reads this board.
    function layOut(r, j) {
        const cmds = [`boardsize ${r.n}`, 'clear_board', `komi ${r.komi}`, `kata-set-rules ${r.rules}`];
        if (r.white.length || r.setup.length === 1) {
            cmds.push(`set_position ${[...r.setup.map(v => `B ${v}`), ...r.white.map(v => `W ${v}`)].join(' ')}`, 'kata-set-rule whiteHandicapBonus 0');
        } else if (r.setup.length) cmds.push(`set_free_handicap ${r.setup.join(' ')}`);
        for (const m of r.moves.slice(0, j)) cmds.push(`play ${m.c} ${m.v}`);
        engineMoves = null;
        cmds.forEach(c => eng.cmd(c).catch(engineError));
    }

    async function judge(r, j, deep) {
        const c = letterOf(r.positions[j].toPlay), v = VISITS[r.n] || VISITS[19];
        layOut(r, j);
        const search = look(c, v[deep ? 2 : 0], true, r.n), pass = look(c === 'B' ? 'W' : 'B', PASS_VISITS, false, r.n).then(a => a.leadB, () => null);
        const a = await search;
        a.passB = await pass; a.deep = !!deep;
        return a;
    }

    // One position of a game, from what is already known if possible (in a room, the host's Mac reads for its guests too)
    async function read(r, j) {
        const list = looksOf(r);
        if (!list[j]) { const a = await judge(r, j); if (!list[j]) list[j] = a; }
        return list[j];
    }

    const canRead = () => (eng.native ? engineReady() : inRoom() && Online.connected());
    // First what is on the screen, then the rest of the game in order; with everything read, a longer look at this position
    function next() {
        for (const j of [at, at + 1, at - 1]) if (j >= 0 && j <= last() && !looks[j]) return { j };
        for (let j = 0; j <= last(); j++) if (!looks[j]) return { j };
        return eng.native && settings.review.best && !looks[at].deep ? { j: at, deep: true } : null;
    }

    async function work() {
        clearTimeout(timer);
        if (busy || !active() || !canRead()) return;
        const job = next(), r = rec, list = looks;
        if (!job) return;
        busy = true;
        let ok = false;
        try {
            const run = () => judge(r, job.j, job.deep);
            const a = !eng.native ? await Online.askLook(job.j) : inRoom() ? await Online.queue(run) : await run();
            if (a) { list[job.j] = a; ok = true; }
        } catch (e) { engineError(e); }
        busy = false;
        if (!active()) return;
        render();
        if (ok || rec !== r) work(); else timer = setTimeout(work, 3000);
    }

    // ---------- what each move gave or took ----------
    const costAt = j => (j >= 0 && j < last() ? moveCost(j, rec.moves, rec.positions, looks) : null);

    // The move that was really played from here, among the best ones: with the points it gained, on the same scale
    function withPlayed(hints) {
        const m = active() && at < last() ? rec.moves[at] : null, a = looks[at], b = looks[at + 1], pos = rec.positions[at];
        if (!m || m.v === 'pass') return hints;
        const i = pos.fromVertex(m.v), same = hints.find(h => h.i === i);
        if (same) { same.played = true; return hints; }
        if (!b || a.passB == null) return hints;
        const s = pos.toPlay, top = hints.length ? hints[0].gain : Infinity;
        return [...hints, { i, gain: Math.min(top, s * (b.leadB - a.passB)), best: false, played: true }];
    }

    function mistakes() {
        const out = [];
        for (let j = 0; j < last(); j++) {
            if (rec.human && rec.moves[j].c !== rec.human) continue;
            const f = costAt(j);
            if (f && f.loss >= MISTAKE && f.best !== f.played) out.push(f);
        }
        return out;
    }

    // ---------- files ----------
    function openFile(name, bytes) {
        if (mode === 'online' || inRoom()) { say('Close the room first, then open the file.'); return; }
        let r;
        try { r = GameFile.read(GameFile.decode(bytes)); }
        catch (e) {
            say(/size/.test(e.message) ? 'That board has a size this app doesn\'t know.' : 'That file has no game of Go in it. The format is SGF.');
            return;
        }
        togglePanel(true);
        start(r, r.cut ? `Read up to move ${r.moves.length}: the board can't follow what comes next.` : '');
    }

    function save() {
        if (!active()) return;
        const mine = settings.online.name || 'Player', name = n => (n === 'You' ? mine : n);
        const text = GameFile.write({ ...rec, names: { B: name(rec.names.B), W: name(rec.names.W) } });
        const file = `${[name(rec.names.B) || 'Black', name(rec.names.W) || 'White'].join(' vs ').replace(/[^\p{L}\p{N} .()-]/gu, '')}${rec.date ? ` ${rec.date}` : ''}.${GameFile.extension}`;
        if (eng.native) { eng.post({ type: 'save', name: file, text }); return; }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: 'application/x-go-sgf' })); a.download = file;
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }

    // ---------- the panel ----------
    const known = () => { let n = 0; for (let j = 0; j <= last(); j++) if (looks[j]) n++; return n; };

    function statusText() {
        const all = last() + 1, n = known();
        if (at === last()) return [`${rec.over.result}. ${rec.over.detail || ''}`.trim(), true];
        if (n < all) return [canRead() ? `KataGo is reading the game… ${n} of ${all}` : '', false];
        return ['', false];
    }

    let listKey = '';
    function renderPanel() {
        if (!active()) return;
        const chip = c => `<span class="chip ${c === 'B' ? 'b' : 'w'}"></span>`, n = known();
        $('reviewWho').innerHTML = ['B', 'W'].map(c => `<span>${chip(c)}${esc(rec.names[c] || colorName(c))}</span>`).join('');
        $('reviewResult').textContent = rec.over.result;
        $('stepAt').textContent = `${at} / ${last()}`;
        $('stepFirst').disabled = $('stepBack').disabled = at === 0;
        $('stepNext').disabled = $('stepLast').disabled = at === last();
        $('reviewBest').checked = settings.review.best;
        $('lossBox').hidden = !settings.aids.feedback;
        const list = mistakes(), key = JSON.stringify([at, n, last(), rec.human, list.map(f => [f.at, f.loss])]);
        if (key === listKey) return;
        listKey = key;
        $('lossTitle').textContent = rec.human ? 'Your mistakes' : 'Mistakes';
        $('lossNote').textContent = n <= last() ? `KataGo has read ${n} of ${last() + 1} positions.` : list.length ? `Moves that cost ${MISTAKE} points or more. Click one to see it.` : `No move cost ${MISTAKE} points or more.`;
        $('losses').innerHTML = list.map(f => `<button type="button" data-j="${f.at}"${f.at === at ? ' class="on"' : ''}>${chip(f.color)}<i>${f.at + 1}</i><b>${esc(f.played)}</b><span>−${fmt(f.loss)}</span></button>`).join('');
    }

    function toggleBest() { settings.review.best = !settings.review.best; saveSettings(); render(); work(); }

    $('losses').addEventListener('click', e => { const b = e.target.closest('button'); if (b) go(+b.dataset.j); });
    $('stepFirst').onclick = () => go(0);
    $('stepBack').onclick = () => step(-1);
    $('stepNext').onclick = () => step(1);
    $('stepLast').onclick = () => go(last());
    $('reviewBest').onchange = toggleBest;
    $('reviewSave').onclick = save;
    $('reviewClose').onclick = () => close();
    $('reviewBtn').onclick = $('overReview').onclick = open;
    $('openFile').onclick = () => eng.post({ type: 'open' });

    // The arrows, and the mouse's back and forward buttons (in the Mac app they arrive through the window, see main.swift)
    document.addEventListener('keydown', e => {
        if (!active() || About.isOpen || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'checkbox') return;
        const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, ArrowUp: 0, End: last(), ArrowDown: last() }[e.key];
        if (to == null) return;
        go(to); e.preventDefault();
    });
    for (const type of ['mousedown', 'mouseup', 'auxclick']) addEventListener(type, e => {
        if (!active() || (e.button !== 3 && e.button !== 4)) return;
        e.preventDefault(); // the browser would leave the page
        if (type === 'mousedown') step(e.button === 3 ? -1 : 1);
    });
    // A file dropped on the window
    addEventListener('dragover', e => e.preventDefault());
    addEventListener('drop', e => {
        e.preventDefault();
        const f = e.dataTransfer && e.dataTransfer.files[0];
        if (f && eng.native && f.size < 4e6) f.arrayBuffer().then(b => openFile(f.name, new Uint8Array(b)));
    });

    return {
        open, close, go, step, openFile, save, ready, work, read, toggleBest, withPlayed, statusText, renderPanel,
        cost: () => costAt(at),
        get active() { return active(); }, get inRoom() { return inRoom(); }, get at() { return at; }, get length() { return last(); }, get record() { return rec; },
    };
})();
