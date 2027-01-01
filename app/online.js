// Weiqi online: a room on this Mac (host) that friends join from a link in their browser.
// One link lets everyone in, up to seven people. Inside, each one chooses Black, White or teacher, and can change without leaving.
// The room opens on the game the host was playing, with KataGo in its seat; anyone can take KataGo's place, and the
// host can seat it again. The host's KataGo plays from there, and reads every position for everyone. Its suggestions
// go only to teachers, and to whoever plays against it.
'use strict';

const Online = (() => {
    const O = {
        isHost: false, myColor: null, status: 'off', why: '',
        room: null, receivedAt: 0, url: null, local: null,
        ws: null, retry: null, seat: null, created: false, closing: false, sent: -1, overShown: false,
        first: null, mine: false, aiKey: '', linkWhy: '', asks: new Map(),
    };

    const send = obj => { if (O.ws && O.ws.readyState === 1) O.ws.send(JSON.stringify(obj)); };
    const started = () => !!(O.room && O.room.started);
    const teacher = () => !!(O.room && O.room.you.teacher);
    const help = () => !!(O.room && O.room.you.help); // gets KataGo's suggestions
    const other = c => (c === 'B' ? 'W' : 'B');
    const seatOf = c => O.room && O.room.seats[c];
    const nameAt = c => (seatOf(c) ? seatOf(c).name : colorName(c));

    // ---------- connection ----------
    function connect(url, hello) {
        let ws;
        try { ws = new WebSocket(url); } catch { O.status = 'reconnecting'; scheduleRetry(); return; }
        O.ws = ws;
        ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', ...hello }));
        ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
        ws.onclose = () => {
            if (O.ws !== ws) return;
            O.ws = null;
            if (O.closing || ['denied', 'closed', 'replaced', 'error'].includes(O.status)) { render(); return; }
            O.status = 'reconnecting'; render();
            scheduleRetry();
        };
    }
    function scheduleRetry() { clearTimeout(O.retry); O.retry = setTimeout(reconnect, 2000); }
    function reconnect() {
        if (O.closing) return;
        if (O.isHost) { if (O.local) connect(`ws://127.0.0.1:${O.local.port}/ws`, { seat: O.local.secret }); }
        else if (O.seat) connect(guestUrl(), { seat: O.seat });
    }
    const guestUrl = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    setInterval(() => send({ t: 'ping' }), 20000);

    // Messages from the Mac app (the room server and the tunnel)
    window.__online = evt => {
        if (!O.isHost) return;
        if (evt.state === 'local') { O.local = evt; connect(`ws://127.0.0.1:${evt.port}/ws`, { seat: evt.secret }); }
        else if (evt.state === 'public') { O.url = evt.url.replace(/\/$/, ''); O.linkWhy = ''; render(); }
        else if (evt.state === 'slow') { O.linkWhy = 'slow'; render(); } // the address exists, but Cloudflare hasn't published it yet
        else if (evt.state === 'error' && /tunnel|cloudflared/.test(evt.why || '')) { O.url = null; O.linkWhy = evt.why; render(); } // no link, but the game goes on here
        else if (evt.state === 'error') { O.status = 'error'; O.why = evt.why || ''; render(); }
        else if (evt.state === 'stopped' && (mode === 'online' || Review.inRoom) && !O.closing) { O.status = 'error'; O.why = 'stopped'; render(); }
    };

    function onMsg(m) {
        switch (m.t) {
            case 'welcome':
                O.status = 'ready';
                if (O.isHost && !O.created) { O.created = true; send({ t: 'create', ...O.first }); }
                if (settings.online.name) send({ t: 'name', name: settings.online.name });
                break;
            case 'seat':
                O.seat = m.secret;
                try { localStorage.setItem('weiqi.seat', m.secret); } catch {}
                history.replaceState(null, '', location.pathname); // the link has done its job
                break;
            case 'denied':
                O.status = 'denied'; O.why = m.why;
                if (!O.isHost && m.why !== 'old' && m.why !== 'full') { try { localStorage.removeItem('weiqi.seat'); } catch {} }
                break;
            case 'closed': O.status = 'closed'; break;
            case 'replaced': O.status = 'replaced'; break;
            case 'invite': eng.post({ type: 'copy', text: `${O.url}/#join=${m.token}` }); return;
            case 'state': applyState(m); return;
            case 'analysis': {
                if (!game || mode !== 'online' || m.k > k()) return;
                const old = analyses[m.k];
                if (!old || m.deep || !old.deep) analyses[m.k] = Object.assign(m.data, { deep: !!m.deep });
                if (m.deep && hintPending === m.k) hintPending = -1;
                break;
            }
            case 'hint-request': if (O.isHost && mode === 'online') hostHint(m.k); return;
            case 'review-ask': if (O.isHost) hostReview(m.k, m.number); return;
            case 'review-look': { const f = O.asks.get(m.k); if (f && O.room && m.number === O.room.number) { O.asks.delete(m.k); f(m.data); } return; }
            default: return;
        }
        render();
    }

    function applyState(m) {
        if (Review.inRoom) { // someone going over the last game stays there until the room has another one on the board
            if (m.game.over && m.number === O.room.number && m.game.moves.length === O.room.game.moves.length) { O.room = m; O.receivedAt = Date.now(); O.myColor = m.you.color; return; }
            Review.close(true);
        }
        const prev = game && O.room ? game.moves : null;
        const sameGame = !!(prev && O.room.game.n === m.game.n && O.room.game.setup.join() === m.game.setup.join() && O.room.game.komi === m.game.komi);
        const moves = m.game.moves;
        const appended = sameGame && moves.length === prev.length + 1 && prev.every((x, i) => x.c === moves[i].c && x.v === moves[i].v);
        const unchanged = sameGame && moves.length === prev.length && prev.every((x, i) => x.c === moves[i].c && x.v === moves[i].v);
        const helpedBefore = help(), had = O.room && O.room.you.role;
        if (O.isHost && O.room && O.room.number !== m.number) O.mine = !!m.ai && (O.mine || !unfinished(loadJSON('weiqi.game')));
        O.room = m; O.receivedAt = Date.now();
        O.myColor = m.you.color;
        if (had !== m.you.role) { hintAt = -1; hintPending = -1; O.sent = -1; }
        if (helpedBefore && !m.you.help && !O.isHost) analyses.forEach(a => { a.moves = []; a.passB = null; }); // players don't keep the hints
        if (!sameGame) { analyses = []; epoch++; }
        else if (!appended && !unchanged) { analyses = analyses.slice(0, Math.min(analyses.length, moves.length + 1)); epoch++; hintAt = -1; hintPending = -1; }
        game = { n: m.game.n, komi: m.game.komi, setup: m.game.setup.slice(), moves: moves.map(x => ({ c: x.c, v: x.v })), over: m.game.over, human: O.myColor || 'B' };
        if (appended) {
            const before = cur(), mv = moves[moves.length - 1], i = before.fromVertex(mv.v), r = i == null ? {} : before.play(i, colorOf(mv.c));
            if (r.pos) {
                positions.push(r.pos);
                if (i >= 0) { view.placed(i); Sound.stone((r.taken || []).length > 0); }
                if (r.taken && r.taken.length) view.removed(r.taken, -colorOf(mv.c));
            } else rebuild();
            hintAt = -1; hintPending = -1;
        } else if (!unchanged) rebuild();
        if (!sameGame) view.setup(game.n, settings.aids.coords);
        O.sent = -1;
        if (m.game.over && !O.overShown) { O.overShown = true; showOver(m.game.over.result, overDetail(m.game.over)); }
        if (!m.game.over) { O.overShown = false; $('over').hidden = true; }
        if (O.isHost) { keepGame(); hostWork(); }
        render();
        hintNow();
    }

    // While KataGo has a seat, the room's game is also the game saved on this Mac: it goes on after the room closes.
    // A game between two people is never saved over it (O.mine).
    const unfinished = g => !!(g && Array.isArray(g.moves) && g.moves.length && !g.over);
    function keepGame() {
        const ai = O.room.ai, o = game.over;
        if (!ai || !O.mine) return;
        saveJSON('weiqi.game', { n: game.n, komi: game.komi, human: other(ai), setup: game.setup, moves: game.moves,
            over: o ? { result: o.result, detail: o.counted ? 'Counted with Chinese rules.' : '', resigned: o.winner === ai && /resignation/.test(o.result) } : null });
    }

    function overDetail(over) {
        const counted = over.counted ? ' Counted with Chinese rules.' : '';
        const me = O.room.you.id, p = over.players || {}; // whoever played it, even if they changed seats since
        if (!over.winner || (p.B !== me && p.W !== me)) return counted.trim();
        return (p[over.winner] === me ? 'You win.' : 'Well played.') + counted;
    }

    // ---------- the host: open and close the room ----------
    function boardMessage() {
        const s = settings.online, t = s.time;
        return {
            n: s.size, handicap: s.handicap, setup: handicapPoints(s.size, s.handicap),
            time: {
                system: t.system, main: Math.round(t.main * 60e3), periods: t.periods, stones: t.stones, inc: Math.round(t.inc * 1e3),
                period: t.system === 'canadian' ? Math.round(t.cperiod * 60e3) : Math.round(t.period * 1e3),
            },
        };
    }

    // Opens the room on the game that is on the board, with KataGo in its seat
    function openRoom() {
        if (!eng.native || mode !== 'offline' || !game) return;
        const o = game.over, resigned = o && (o.resigned || /resigned/.test(o.detail || '')) && !/resignation/.test(o.result);
        Object.assign(O, { isHost: true, myColor: game.human, status: 'starting', why: '', linkWhy: '', room: null, url: null, local: null, created: false, closing: false, sent: -1,
            overShown: !!o, mine: true, aiKey: '',
            first: { n: game.n, komi: game.komi, setup: game.setup, moves: game.moves, hostColor: game.human, over: o ? { result: o.result + (resigned ? ' by resignation' : ''), counted: /Counted/.test(o.detail || '') } : null } });
        mode = 'online';
        epoch++; hintAt = -1; hintPending = -1; botThinking = false; engineMoves = null;
        disarm($('resignBtn'));
        $('over').hidden = true;
        eng.post({ type: 'online-start' });
        render();
    }

    function shutRoom() {
        O.closing = true;
        clearTimeout(O.retry);
        if (O.ws) { const ws = O.ws; O.ws = null; try { ws.close(); } catch {} }
        eng.post({ type: 'online-stop' });
        Object.assign(O, { isHost: false, myColor: null, status: 'off', room: null, url: null, local: null });
    }

    function closeRoom() {
        shutRoom();
        backToOffline();
    }

    // The room has one link, the same for everyone
    function copyLink(e) {
        const b = e.currentTarget;
        send({ t: 'invite' });
        b.textContent = 'Copied'; clearTimeout(b._c); b._c = setTimeout(() => { b.textContent = 'Copy the link'; }, 1600);
    }
    $('copyInvite').onclick = copyLink;

    // ---------- the host's KataGo works for everyone ----------
    let chain = Promise.resolve();
    const queue = fn => { const done = chain.then(fn); chain = done.catch(e => console.warn(e)); return done; };

    const computerTurn = () => !!(O.room && O.room.ai && O.room.started && !O.room.scoring && game && !game.over && letterOf(cur().toPlay) === O.room.ai);

    // KataGo's move, at the level chosen on this Mac. The key says which board it was asked about: every message from
    // the room comes through here, and each board needs only one answer.
    function computerMove() {
        const at = k(), c = O.room.ai, rev = O.room.rev, key = `${rev}.${at}.${c}`;
        if (O.aiKey === key) return;
        O.aiKey = key;
        const still = () => O.aiKey === key && computerTurn() && O.room.rev === rev && k() === at;
        queue(async () => {
            if (!still()) return;
            const t0 = performance.now();
            try {
                await syncOnline();
                if (!still()) return; // the room may have closed: KataGo's board belongs to another game now
                levelCommands().forEach(x => eng.cmd(x).catch(engineError));
                const a = parseAnalysis(await eng.cmd(`kata-genmove_analyze ${c} ownership true rootInfo true`), game.n, c), v = a.play || 'pass';
                engineMoves = null; // KataGo has put its stone on its own board: lay it out again next time
                await sleep(Math.max(0, 420 - (performance.now() - t0)));
                if (!still()) return;
                send({ t: 'analysis', k: at, data: a });
                send({ t: 'ai-move', k: at, rev, v: v.toLowerCase() === 'resign' ? 'resign' : v });
            } catch (e) { O.aiKey = ''; engineMoves = null; engineError(e); }
        });
    }

    async function syncOnline() {
        const key = gameKey(), list = game.moves;
        const e = engineMoves;
        if (e && e.key === key && e.list && e.list.length <= list.length && e.list.every((x, i) => x.c === list[i].c && x.v === list[i].v)) {
            await Promise.all(list.slice(e.list.length).map(m => eng.cmd(`play ${m.c} ${m.v}`))); // queued together, so nothing slips in between
            engineMoves = { key, moves: list.length, list: list.map(x => ({ ...x })) };
        } else {
            await syncEngine();
            engineMoves.list = list.map(x => ({ ...x }));
        }
    }

    function hostWork() {
        if (!engineReady() || !game || !O.room) return;
        if (computerTurn()) { computerMove(); return; }
        O.aiKey = '';
        const my = epoch, at = k();
        queue(async () => {
            if (my !== epoch || at !== k() || !O.room) return;
            await syncOnline();
            if (!O.room) return;
            if (O.room.scoring && !game.over) {
                const r = await finalScore();
                send({ t: 'result', k: at, winner: r.winner, result: r.result });
                return;
            }
            if (my !== epoch || game.over || analyses[at]) return;
            const search = look(letterOf(positions[at].toPlay)), pass = passLook(at), a = await search;
            a.passB = await pass;
            if (my === epoch) send({ t: 'analysis', k: at, data: a });
        });
    }

    function hostHint(at) {
        if (!engineReady()) return;
        const my = epoch;
        queue(async () => {
            if (my !== epoch || at !== k() || (analyses[at] && analyses[at].deep)) return;
            await syncOnline();
            if (my !== epoch) return;
            const a = await deepAnalyze(at);
            if (my === epoch) send({ t: 'analysis', k: at, data: a, deep: true });
        });
    }

    // ---------- going over the last game ----------
    // Once it's over there is nothing left to give away: everyone may see what KataGo thinks of it. The host's Mac reads it for all.
    function players() {
        const p = (game.over && game.over.players) || {}, r = O.room, name = c => (r.people.find(x => x.id === p[c]) || {}).name || nameAt(c);
        const mine = p.B === r.you.id ? 'B' : p.W === r.you.id ? 'W' : game.over && game.over.players ? null : O.myColor;
        return { mine, names: { B: name('B'), W: name('W') } };
    }
    const lastGame = number => !!(O.room && O.room.number === number && O.room.game.over);
    function hostReview(at, number) {
        const key = `${number}.${at}`;
        if (!engineReady() || !lastGame(number) || O.reading === key) return;
        O.reading = key;
        const g = O.room.game, r = { n: g.n, komi: g.komi, rules: 'chinese', setup: g.setup, white: [], first: g.setup.length ? 'W' : 'B', moves: g.moves };
        r.positions = GameFile.replay(r);
        queue(async () => {
            if (!lastGame(number) || !r.positions[at]) return;
            send({ t: 'review-look', k: at, number, data: await Review.read(r, at) });
        }).catch(engineError).finally(() => { if (O.reading === key) O.reading = ''; });
    }
    function askLook(at) {
        return new Promise((resolve, reject) => {
            const t = setTimeout(() => { O.asks.delete(at); reject(new Error('no answer')); }, 25000);
            O.asks.set(at, a => { clearTimeout(t); resolve(a); });
            send({ t: 'review-ask', k: at });
        });
    }

    // ---------- the guest ----------
    function startGuest() {
        mode = 'online';
        O.isHost = false;
        try { O.seat = localStorage.getItem('weiqi.seat'); } catch {}
        const m = location.hash.match(/join=([\w-]{16,64})/);
        if (m) { O.status = 'connecting'; connect(guestUrl(), { join: m[1], seat: O.seat }); } // someone who opens the link again keeps their place
        else if (O.seat) { O.status = 'connecting'; connect(guestUrl(), { seat: O.seat }); }
        else O.status = 'nolink';
        render();
    }

    // ---------- playing ----------
    function myTurn() {
        return !!(O.room && O.status === 'ready' && O.room.started && game && !game.over && !O.room.scoring && O.myColor
            && letterOf(cur().toPlay) === O.myColor && O.sent !== k());
    }

    function click(i) {
        if (!O.room || !game || game.over) return;
        const v = cur().toVertex(i);
        if (teacher()) { if (started()) send({ t: 'teach', v }); return; }
        if (!myTurn()) return;
        const r = cur().play(i, colorOf(O.myColor));
        if (r.error) { illegal(r.error); return; }
        O.sent = k();
        send({ t: 'move', v });
        render();
    }

    function pass() { if (myTurn()) { O.sent = k(); send({ t: 'move', v: 'pass' }); render(); } }
    function resign() { if (O.myColor && started() && !game.over) send({ t: 'resign' }); }
    function undo() {
        if (!O.room || !O.myColor) return;
        if (O.myColor && O.room.undoAsk === O.myColor) send({ t: 'undo-cancel' });
        else if (!O.room.undoAsk && game.moves.some(m => m.c === O.myColor)) send({ t: 'undo-ask' });
    }
    function answerUndo(ok) { send({ t: 'undo-answer', ok }); }
    function clearTeach() { send({ t: 'teach-clear' }); }
    function chooseRole(b) {
        const want = b.dataset.v, r = O.room;
        if (!r || r.you.role === want) return;
        const go = () => send({ t: 'role', role: want });
        if (O.myColor && r.started && game.moves.length && !game.over) arm(b, 'Sure?', go); else go(); // don't leave a game by accident
    }
    function newRoomGame() { send({ t: 'new-game', ...boardMessage() }); }
    function rematch() { if (O.isHost) send({ t: 'rematch' }); $('over').hidden = true; }

    function requestHint(at) {
        if (!help()) return;
        hintPending = at;
        if (O.isHost) hostHint(at); else send({ t: 'hint-request', k: at });
        render();
    }

    function teachStones() {
        if (!O.room || !game || O.room.game.n !== game.n || O.room.game.moves.length !== k()) return null;
        return O.room.teach.map(s => ({ i: cur().fromVertex(s.v), c: colorOf(s.c) })).filter(s => s.i != null);
    }

    // ---------- words on the page ----------
    function errorText(why) {
        if (/node/.test(why)) return 'Rooms need Node.js. In Terminal: brew install node';
        if (/cloudflared-missing/.test(why)) return 'Rooms need cloudflared. In Terminal: brew install cloudflared';
        if (/tunnel/.test(why)) return 'No link to the internet. Check the connection, close the room and invite again.';
        if (why === 'slow') return 'Cloudflare is slow to publish the link today. It can take several minutes: keep the room open and it will appear here.';
        if (/stopped/.test(why)) return 'The room stopped. Close it and invite again.';
        return 'Something went wrong with the room. Close it and try again.';
    }

    function statusText() {
        switch (O.status) {
            case 'starting': return ['Opening the room…', true];
            case 'error': return [errorText(O.why), true];
            case 'connecting': return ['Joining the room…', true];
            case 'denied': return [O.why === 'old' ? 'This link doesn\'t work any more. Ask for a new one.' : O.why === 'full' ? 'The room is full. Try again when someone leaves.' : 'This room is closed.', true];
            case 'closed': return ['The host closed the room.', true];
            case 'replaced': return ['This seat was opened on another device.', true];
            case 'reconnecting': return ['Connection lost. Reconnecting…', true];
            case 'nolink': return ['This board opens from an invitation link.', true];
        }
        if (!O.room || !game) return ['Opening the room…', true];
        if (O.isHost && eng.state === 'failed') return ['KataGo stopped. Press R to wake it up.', true];
        if (game.over) return [`${game.over.result}. ${overDetail(game.over)}`.trim(), true];
        if (!O.room.you.role) return ['Choose what you are: Black, White or teacher', true];
        if (!O.room.started) {
            const free = ['B', 'W'].filter(c => !seatOf(c));
            return [free.length === 2 ? 'Waiting for two players' : `Waiting for someone to play ${colorName(free[0])}`, true];
        }
        if (O.room.scoring) return ['Both passed. KataGo is counting…', true];
        if (O.room.undoAsk && O.myColor && O.room.undoAsk !== O.myColor) return [`${nameAt(O.room.undoAsk)} asks to take back a move`, true];
        const last = game.moves[k() - 1];
        if (teacher()) return [`${colorName(cur().toPlay)} to play · click the board to suggest a move`, false];
        if (myTurn()) return last && last.v === 'pass' ? [`${nameAt(last.c)} passed. Pass too to end the game and count.`, true] : [!k() && O.room.time.system !== 'none' ? 'Your move · the clock starts when you play' : 'Your move', false];
        return [`${nameAt(letterOf(cur().toPlay))} is thinking…`, false];
    }

    function turnText() {
        if (!started()) return 'Waiting for players';
        if (!O.myColor) return `${colorName(cur().toPlay)} to play`;
        return myTurn() || (O.sent === k() && letterOf(cur().toPlay) === O.myColor) ? 'Your move' : 'Opponent to play';
    }

    // ---------- clocks ----------
    const mmss = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    function clock(c) {
        const r = O.room; if (!r || r.time.system === 'none') return null;
        const t = r.time, kk = r.clocks[c];
        const e = r.running === c ? r.elapsed + (Date.now() - O.receivedAt) : r.turn === c ? r.elapsed : 0; // a waiting clock keeps what it had
        switch (t.system) {
            case 'absolute': return { main: mmss(kk.main - e), low: kk.main - e < 30e3 };
            case 'fischer': return { main: mmss(kk.main - e), extra: `+${t.inc / 1000}s`, low: kk.main - e < 20e3 };
            case 'byoyomi': {
                if (kk.main - e > 0) return { main: mmss(kk.main - e), extra: `then ${kk.periods}×${t.period / 1000}s` };
                const over = e - kk.main, left = kk.periods - Math.floor(over / t.period);
                return { main: mmss(left > 0 ? t.period - (over % t.period) : 0), extra: `byo-yomi · ${Math.max(0, left)} left`, low: true };
            }
            case 'canadian': {
                if (!kk.ot && kk.main - e > 0) return { main: mmss(kk.main - e), extra: `then ${t.stones} stones / ${t.period / 60e3} min` };
                const left = kk.ot ? kk.left - e : t.period - (e - kk.main);
                return { main: mmss(left), extra: `${kk.ot ? kk.stones : t.stones} stones to play`, low: left < 60e3 };
            }
        }
        return null;
    }

    function renderClocks() {
        if (!O.room) return;
        let line = [];
        for (const c of ['B', 'W']) {
            const el = document.querySelector(`#roomBox [data-clock="${c}"]`), k2 = clock(c);
            if (el) {
                el.textContent = k2 ? k2.main : '';
                el.classList.toggle('low', !!(k2 && k2.low));
                const ex = document.querySelector(`#roomBox [data-extra="${c}"]`);
                if (ex) ex.textContent = k2 && k2.extra ? k2.extra : '';
            }
            if (k2) line.push(`<span class="${O.room.running === c ? 'run' : ''}"><i class="chip ${c === 'B' ? 'b' : 'w'}"></i>${k2.main}</span>`);
        }
        $('clockline').innerHTML = line.join('');
        document.querySelectorAll('#roomBox .seat').forEach(s => s.classList.toggle('run', O.room.running === s.dataset.c));
    }
    setInterval(() => { if (mode === 'online' && O.room && O.room.running) renderClocks(); }, 250);

    function renderPanel() {
        const r = O.room, you = r && r.you;
        const label = p => `${esc(p.name)}${p.id === you.id ? ' <small>(you)</small>' : ''}`;
        const dot = p => `<span class="dot ${p.online ? 'on' : ''}" title="${p.online ? 'Connected' : 'Not connected'}"></span>`;
        let h = '';
        if (r) {
            h += '<div class="seats">';
            for (const c of ['B', 'W']) {
                const p = seatOf(c);
                h += `<div class="seat" data-c="${c}"><i class="chip ${c === 'B' ? 'b' : 'w'}"></i><span class="who${p ? '' : ' free'}">${p ? label(p) : 'Free'}</span>${p ? dot(p) : ''}`
                    + `<span class="clk"><b data-clock="${c}"></b><small data-extra="${c}"></small></span></div>`;
            }
            const rest = r.people.filter(p => p.role !== 'B' && p.role !== 'W' && p.online);
            rest.forEach((p, j) => {
                h += `<div class="seat${j ? '' : ' teacher-seat'}"><span class="${p.role ? 'brush' : 'brush none'}"></span><span class="who">${label(p)}</span>${dot(p)}`
                    + `<span class="clk"><small>${p.role ? 'Teacher' : 'Choosing…'}</small></span></div>`;
            });
            h += '</div>';
            if (r.undoAsk && O.myColor && r.undoAsk !== O.myColor && !game.over) {
                h += `<div class="ask"><p>${esc(nameAt(r.undoAsk))} asks to take back the last move.</p><button type="button" class="small-btn" data-act="undo-yes">Allow</button><button type="button" class="small-btn ghost" data-act="undo-no">Decline</button></div>`;
            }
            if (teacher()) h += '<p class="sub">Click the board to place a teaching stone for the player to move; click it again to take it away. They vanish when a real move is played.</p>';
        }
        $('roomBox').innerHTML = h;
        renderClocks();

        // who I am: a seat is free when nobody has it, or when its player is gone
        $('roleBox').hidden = !r;
        document.querySelectorAll('#roleSeg button').forEach(b => {
            const v = b.dataset.v, s = v === 'T' ? null : seatOf(v), ai = !!(s && s.id === 'ai'), taken = !!(s && s.online && s.id !== you.id && !ai);
            b.classList.toggle('on', !!you && you.role === v);
            b.disabled = taken;
            b.title = taken ? `${s.name} is playing ${colorName(v)}` : ai ? 'Take KataGo\'s place' : '';
        });
        document.querySelectorAll('#aiSeg button').forEach(b => {
            const v = b.dataset.v, s = v && seatOf(v);
            b.classList.toggle('on', !!r && (r.ai || '') === v);
            b.disabled = !!(s && s.online && s.id !== 'ai');
            b.title = b.disabled ? `${s.name} is playing ${colorName(v)}` : '';
        });
        $('roleNote').textContent = !r ? '' : `${you.role ? 'You can change at any time.' : 'Choose to begin.'} ${r.ai ? 'Against KataGo, the player can ask for hints too.' : 'Between two people, only teachers see KataGo\'s hints.'}`;
        if (document.activeElement !== $('myName')) $('myName').value = settings.online.name;
        $('myName').placeholder = you ? (r.people.find(p => p.id === you.id) || {}).name || '' : '';

        // the room's link and the next game
        $('copyInvite').hidden = !O.url; $('inviteState').hidden = !!O.url;
        $('inviteState').textContent = O.linkWhy ? errorText(O.linkWhy) : 'Preparing…';
        $('peopleCount').textContent = r ? `${r.people.filter(p => p.online).length} of ${r.max} here` : '';
        $('overNew').hidden = !O.isHost;
        $('overNew').textContent = O.isHost ? 'Play again, colours swapped' : 'New game';
    }

    $('roomBox').addEventListener('click', e => {
        const b = e.target.closest('[data-act]'); if (!b) return;
        if (b.dataset.act === 'undo-yes') answerUndo(true);
        else if (b.dataset.act === 'undo-no') answerUndo(false);
    });

    function renderButtons() {
        const tch = teacher(), over = !game || game.over;
        $('hintBtn').disabled = !hintVisible();
        $('passBtn').disabled = !myTurn();
        $('undoBtn').disabled = tch || !started() || over || !O.myColor || !(O.room.undoAsk === O.myColor || (!O.room.undoAsk && game.moves.some(m => m.c === O.myColor)));
        $('undoBtn').textContent = O.myColor && O.room && O.room.undoAsk === O.myColor ? 'Asked…' : 'Undo';
        const rb = $('resignBtn');
        if (!rb.classList.contains('armed')) rb.textContent = tch ? 'Clear' : 'Resign';
        rb.disabled = tch ? !(O.room && O.room.teach.length) : (!started() || over || !O.myColor);
    }

    // ---------- inviting, and the form for the next game ----------
    function renderForm() {
        const s = settings.online, t = s.time, net = navigator.onLine !== false;
        $('openRoom').disabled = !net;
        $('openNote').textContent = net ? 'Friends, teachers, or your own iPad: one link lets everyone in, from any browser, up to seven people. Everyone chooses to play or to teach, and this game goes on.' : 'Inviting needs the internet. The rest works without it.';
        $('nextGame').disabled = !O.room;
        document.querySelectorAll('.seg[data-osetting]').forEach(seg => seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', String(s[seg.dataset.osetting]) === b.dataset.v)));
        $('timeSystem').value = t.system;
        for (const [id, key] of [['tMain', 'main'], ['tPeriods', 'periods'], ['tPeriod', 'period'], ['tStones', 'stones'], ['tCPeriod', 'cperiod'], ['tInc', 'inc']]) if (document.activeElement !== $(id)) $(id).value = t[key];
        document.querySelectorAll('[data-for]').forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(t.system); });
        const notes = {
            none: 'No clock: take all the time you like.',
            byoyomi: 'Main time, then each move must be played within a period. Run out of periods and you lose.',
            fischer: 'Each move you play adds a few seconds to your clock.',
            canadian: 'Main time, then a block of stones to play within a set time.',
            absolute: 'One amount of time for the whole game.',
        };
        $('timeNote').textContent = notes[t.system];
    }
    document.querySelectorAll('.seg[data-osetting]').forEach(seg => seg.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        const key = seg.dataset.osetting;
        settings.online[key] = +b.dataset.v;
        saveSettings(); renderForm();
    }));
    $('timeSystem').onchange = e => { settings.online.time.system = e.target.value; saveSettings(); renderForm(); };
    for (const [id, key, lo, hi] of [['tMain', 'main', 0, 180], ['tPeriods', 'periods', 1, 30], ['tPeriod', 'period', 5, 300], ['tStones', 'stones', 1, 50], ['tCPeriod', 'cperiod', 1, 30], ['tInc', 'inc', 0, 120]]) {
        $(id).onchange = e => { const v = Math.min(hi, Math.max(lo, +e.target.value || lo)); settings.online.time[key] = v; saveSettings(); renderForm(); };
    }
    $('openRoom').onclick = openRoom;
    addEventListener('online', renderForm); addEventListener('offline', renderForm);
    $('nextGame').onclick = e => {
        if (game && game.moves.length && !game.over) arm(e.currentTarget, 'This ends the game. Again?', newRoomGame);
        else newRoomGame();
    };
    $('aiSeg').addEventListener('click', e => {
        const b = e.target.closest('button'), r = O.room;
        if (!b || !r || (r.ai || '') === b.dataset.v) return;
        send({ t: 'ai-seat', role: b.dataset.v || null });
    });
    $('roleSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) chooseRole(b); });
    $('myName').onchange = e => { settings.online.name = e.target.value.trim().slice(0, 20); saveSettings(); send({ t: 'name', name: settings.online.name }); };
    $('myName').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
    $('closeRoom').onclick = e => arm(e.currentTarget, 'Close it for everyone?', closeRoom);
    renderForm();

    return {
        get myColor() { return O.myColor; }, get teacher() { return teacher(); }, get help() { return help(); },
        get ai() { return O.room && O.room.ai; }, get isHost() { return O.isHost; },
        // whose moves the teacher follows when the other side is KataGo
        get student() { return O.room && O.room.ai ? other(O.room.ai) : null; },
        computerTurn, started, myTurn, click, pass, resign, undo, rematch, clearTeach, requestHint, teachStones,
        statusText, turnText, renderForm, renderPanel, renderButtons, startGuest, players, queue, askLook,
        connected: () => O.status === 'ready' && !!O.room,
        engineReady: () => { engineMoves = null; O.aiKey = ''; hostWork(); },
    };
})();
