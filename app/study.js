// The free board: put down stones of either colour, take them off, and ask KataGo about any position.
// It has its own board and its own saved record (weiqi.study): the game against KataGo waits untouched.
'use strict';

const Study = (() => {
    const BOARD_KEY = 'weiqi.study'; // { 9: [steps], 13: [steps], 19: [steps] }
    // A step is a stone { c, v }, a stone taken off { off: v }, or the whole board cleared { clear: true }
    let boards = {};
    let parked = null; // the game against KataGo, while the free board is out
    let busy = false, timer = 0;

    const active = () => mode === 'study';

    // Any colour can come next here. Ko only binds the side that would take straight back.
    function giveTurn(p, color) {
        p.toPlay = color;
        p.ko = color === p.next ? p.koAt : -1;
    }

    // The board after one more step, or the reason it can't be played
    function after(p, step) {
        let r;
        if (step.clear) r = { pos: new Position(p.n) };
        else if (step.off) {
            const i = p.fromVertex(step.off);
            if (i == null || i < 0 || !p.grid[i]) return { error: 'empty' };
            r = { pos: p.clone() };
            r.pos.grid[i] = 0; r.pos.ko = -1;
        } else {
            const i = p.fromVertex(step.v);
            if (i == null || i < 0) return { error: 'off the board' };
            giveTurn(p, colorOf(step.c));
            r = p.play(i);
            if (r.error) return r;
        }
        r.pos.next = step.off ? p.next : r.pos.toPlay; // whose turn it would be, taking turns
        r.pos.koAt = r.pos.ko;
        return r;
    }

    function chooseTurn() {
        const s = settings.study.stone, p = cur();
        giveTurn(p, s === 'turns' ? p.next : colorOf(s));
    }

    function load(n) {
        const steps = Array.isArray(boards[n]) ? boards[n] : [];
        epoch++; hintAt = -1; hintPending = -1; botThinking = false; engineMoves = null;
        game = { n, komi: 7.5, human: null, setup: [], moves: [], over: null };
        const p0 = new Position(n);
        p0.next = BLACK; p0.koAt = -1;
        positions = [p0]; analyses = [];
        for (const step of steps) {
            const r = after(cur(), step);
            if (!r.pos) break;
            game.moves.push(step); positions.push(r.pos);
        }
        boards[n] = game.moves;
        chooseTurn();
        view.anim = [];
        view.setup(n, settings.aids.coords);
        render();
        lookSoon();
    }

    function open() {
        if (mode !== 'offline') return;
        parked = { game, positions, analyses };
        mode = 'study';
        disarm($('resignBtn'));
        $('over').hidden = true;
        boards = loadJSON(BOARD_KEY) || {};
        load(settings.study.size);
    }

    // Back to the game against KataGo, exactly as it was
    function close() {
        if (!active()) return;
        clearTimeout(timer);
        epoch++; hintAt = -1; hintPending = -1; botThinking = false; engineMoves = null;
        ({ game, positions, analyses } = parked);
        parked = null;
        mode = 'offline';
        view.anim = [];
        view.setup(game.n, settings.aids.coords);
        render();
        resumeGame();
    }

    // ---------- the stones ----------
    function add(step) {
        const r = after(cur(), step);
        if (r.error) { chooseTurn(); illegal(r.error); return null; }
        game.moves.push(step); positions.push(r.pos);
        hintAt = -1;
        chooseTurn();
        saveJSON(BOARD_KEY, boards);
        return r;
    }

    function click(i) {
        const p = cur(), v = p.toVertex(i), there = p.grid[i];
        if (there) {
            if (add({ off: v })) view.removed([i], there);
        } else {
            const color = p.toPlay, r = add({ c: letterOf(color), v });
            if (!r) return;
            view.placed(i); Sound.stone(r.taken.length > 0);
            if (r.taken.length) view.removed(r.taken, -color);
        }
        render(); lookSoon();
    }

    const empty = () => cur().grid.every(c => !c);

    function clear() {
        if (empty()) return;
        const grid = cur().grid, all = c => [...grid.keys()].filter(i => grid[i] === c);
        add({ clear: true });
        view.removed(all(BLACK), BLACK); view.removed(all(WHITE), WHITE);
        render(); lookSoon();
    }

    function undo() {
        if (!game.moves.length) return;
        epoch++; hintAt = -1; hintPending = -1;
        game.moves.pop(); positions.pop();
        analyses.length = Math.min(analyses.length, positions.length);
        retake();
        saveJSON(BOARD_KEY, boards);
        render(); lookSoon();
    }

    // Gives the turn to the chosen colour; what KataGo saw for the other one no longer counts
    function retake() {
        const was = cur().toPlay;
        chooseTurn();
        if (cur().toPlay !== was) analyses.length = Math.min(analyses.length, k());
    }

    function setStone(s) {
        settings.study.stone = s; saveSettings();
        const was = cur().toPlay;
        retake();
        if (cur().toPlay !== was) { epoch++; hintAt = -1; hintPending = -1; }
        render(); lookSoon();
    }

    function setSize(n) {
        if (n === game.n) return;
        settings.study.size = n; saveSettings();
        load(n);
    }

    // ---------- KataGo ----------
    // Lays the stones out for KataGo. After a ko capture it gets the board before it and then the capture, so it knows about the ko.
    // Queued without waiting, so the search that follows always reads this board.
    function layOut() {
        const p = cur(), last = game.moves[k() - 1], ko = p.ko >= 0;
        const from = ko ? positions[k() - 1] : p, stones = [];
        from.grid.forEach((c, i) => { if (c) stones.push(`${letterOf(c)} ${from.toVertex(i)}`); });
        const cmds = [`boardsize ${game.n}`, 'clear_board', `komi ${game.komi}`, 'kata-set-rules chinese', 'kata-set-rule whiteHandicapBonus 0'];
        if (stones.length) cmds.push(`set_position ${stones.join(' ')}`);
        if (ko) cmds.push(`play ${last.c} ${last.v}`);
        cmds.push(...levelCommands());
        engineMoves = null;
        cmds.forEach(c => eng.cmd(c).catch(engineError));
    }

    // Only looks when something on the page needs it
    const wanted = () => { const a = settings.aids; return a.score || a.feedback || a.territory || a.best; };
    const known = () => analyses[k()] && analyses[k()].passB != null;

    function lookSoon() { clearTimeout(timer); timer = setTimeout(look1, 250); }

    // One look at a time, always at the latest board: stones placed quickly don't pile up
    async function look1() {
        if (!active() || busy || !engineReady() || hintPending >= 0 || !wanted() || known()) return;
        const my = epoch, at = k();
        busy = true;
        let failed = false;
        try {
            layOut();
            const search = look(letterOf(cur().toPlay)), pass = passLook(at), a = await search;
            if (my === epoch && !(analyses[at] && analyses[at].deep)) { analyses[at] = a; render(); }
            const passB = await pass;
            if (my === epoch && analyses[at] && analyses[at].passB == null) { analyses[at] = { ...analyses[at], passB }; render(); }
            failed = passB == null;
        } catch (e) { failed = true; engineError(e); }
        busy = false;
        if (!failed) lookSoon(); // the board may have changed meanwhile
    }

    // ---------- the panel ----------
    function statusText() { return [`${colorName(cur().toPlay)} next · click a stone to take it off`, false]; }

    function renderPanel() {
        document.querySelectorAll('#stoneSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === settings.study.stone));
        document.querySelectorAll('#studySize button').forEach(b => b.classList.toggle('on', +b.dataset.v === game.n));
        $('undoBtn').disabled = !game.moves.length;
        $('resignBtn').disabled = empty();
    }

    $('stoneSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setStone(b.dataset.v); });
    $('studySize').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setSize(+b.dataset.v); });

    return {
        open, close, click, clear, undo, setStone, layOut, lookSoon, statusText, renderPanel,
        get parkedGame() { return parked && parked.game; },
        stones: () => cur().grid.reduce((s, c) => s + (c ? 1 : 0), 0),
    };
})();
