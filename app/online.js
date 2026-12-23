// Weiqi online: a room on this Mac (host) that friends join from a link in their browser.
// Either the host plays (links: an opponent and a teacher) or the host teaches (links: two players).
// The host's KataGo reads every position and sends what it sees to everyone in the room.
'use strict';

const Online = (() => {
    const O = {
        isHost: false, role: null, myColor: null, status: 'off', why: '',
        room: null, receivedAt: 0, invites: null, url: null, local: null,
        ws: null, retry: null, seat: null, created: false, closing: false, sent: -1, overShown: false,
    };

    const send = obj => { if (O.ws && O.ws.readyState === 1) O.ws.send(JSON.stringify(obj)); };
    const R = () => O.room;
    const started = () => !!(O.room && O.room.started);
    const teacher = () => (O.room ? !!O.room.you.teacher : O.role === 'teacher');
    const hostTeaches = () => (O.room ? !!O.room.hostTeaches : O.isHost && settings.online.color === 'T');
    const roleName = r => (r === O.role ? 'You' : 'Your opponent');
    const seatOf = c => O.room && O.room.players.seats.find(p => p.color === c);
    const playerLabel = r => (r === 'p1' ? 'Player 1' : r === 'p2' ? 'Player 2' : r === 'host' ? 'Host' : 'Guest');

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
        else if (evt.state === 'public') { O.url = evt.url.replace(/\/$/, ''); render(); }
        else if (evt.state === 'error') { O.status = 'error'; O.why = evt.why || ''; render(); }
        else if (evt.state === 'stopped' && mode === 'online' && !O.closing) { O.status = 'error'; O.why = 'stopped'; render(); }
    };

    function onMsg(m) {
        switch (m.t) {
            case 'welcome':
                O.role = m.role; O.status = 'ready';
                if (O.isHost && !O.created) { O.created = true; send(createMessage()); }
                break;
            case 'seat':
                O.seat = m.secret;
                try { localStorage.setItem('weiqi.seat', m.secret); } catch {}
                history.replaceState(null, '', location.pathname); // the link has done its job
                break;
            case 'denied':
                O.status = 'denied'; O.why = m.why;
                if (!O.isHost && m.why !== 'used') { try { localStorage.removeItem('weiqi.seat'); } catch {} }
                break;
            case 'closed': O.status = 'closed'; break;
            case 'replaced': O.status = 'replaced'; break;
            case 'invites': { const { t, ...inv } = m; O.invites = inv; break; }
            case 'state': applyState(m); return;
            case 'analysis': {
                if (!game || m.k > k()) return;
                const old = analyses[m.k];
                if (!old || m.deep || !old.deep) analyses[m.k] = Object.assign(m.data, { deep: !!m.deep });
                if (m.deep && hintPending === m.k) hintPending = -1;
                break;
            }
            case 'hint-request': if (O.isHost) hostHint(m.k); return;
            default: return;
        }
        render();
    }

    function applyState(m) {
        const prev = game && O.room ? game.moves : null;
        const sameGame = !!(prev && O.room.game.n === m.game.n && O.room.game.setup.join() === m.game.setup.join() && O.room.game.komi === m.game.komi);
        const moves = m.game.moves;
        const appended = sameGame && moves.length === prev.length + 1 && prev.every((x, i) => x.c === moves[i].c && x.v === moves[i].v);
        const unchanged = sameGame && moves.length === prev.length && prev.every((x, i) => x.c === moves[i].c && x.v === moves[i].v);
        O.room = m; O.receivedAt = Date.now();
        O.myColor = m.you.color; O.role = m.you.role;
        if (!sameGame) { analyses = []; epoch++; }
        else if (!appended && !unchanged) { analyses = analyses.slice(0, Math.min(analyses.length, moves.length + 1)); epoch++; hintAt = -1; }
        game = { n: m.game.n, komi: m.game.komi, setup: m.game.setup.slice(), moves: moves.map(x => ({ c: x.c, v: x.v })), over: m.game.over, human: O.myColor || 'B' };
        if (appended) {
            const before = cur(), mv = moves[moves.length - 1], i = before.fromVertex(mv.v), r = i == null ? {} : before.play(i, colorOf(mv.c));
            if (r.pos) {
                positions.push(r.pos);
                if (i >= 0) { view.placed(i); Sound.stone((r.taken || []).length > 0); }
                if (r.taken && r.taken.length) view.removed(r.taken, -colorOf(mv.c));
            } else rebuild();
            hintAt = -1;
        } else if (!unchanged) rebuild();
        if (!sameGame) view.setup(game.n, settings.aids.coords);
        O.sent = -1;
        if (m.game.over && !O.overShown) { O.overShown = true; showOver(m.game.over.result, overDetail(m.game.over)); }
        if (!m.game.over) { O.overShown = false; $('over').hidden = true; }
        if (O.isHost) hostWork();
        render();
    }

    function overDetail(over) {
        const counted = over.counted ? ' Counted with Chinese rules.' : '';
        if (!O.myColor || !over.winner) return counted.trim();
        return (over.winner === O.myColor ? 'You win.' : 'Well played.') + counted;
    }

    // ---------- the host: open and close the room ----------
    function createMessage() {
        const s = settings.online, t = s.time;
        return {
            t: 'create', n: s.size, hostColor: s.color, handicap: s.handicap, setup: handicapPoints(s.size, s.handicap),
            time: {
                system: t.system, main: Math.round(t.main * 60e3), periods: t.periods, stones: t.stones, inc: Math.round(t.inc * 1e3),
                period: t.system === 'canadian' ? Math.round(t.cperiod * 60e3) : Math.round(t.period * 1e3),
            },
        };
    }

    function openRoom() {
        if (!eng.native || mode === 'online') return;
        const asTeacher = settings.online.color === 'T';
        Object.assign(O, { isHost: true, role: 'host', myColor: asTeacher ? null : settings.online.color, status: 'starting', why: '', room: null, invites: null, url: null, local: null, created: false, closing: false, sent: -1, overShown: false });
        mode = 'online';
        epoch++; hintAt = -1; hintPending = -1; botThinking = false; engineMoves = null;
        $('over').hidden = true;
        const s = settings.online;
        game = { n: s.size, komi: s.handicap >= 2 ? 0.5 : 7.5, human: asTeacher ? 'B' : s.color, setup: handicapPoints(s.size, s.handicap), moves: [], over: null };
        analyses = [];
        rebuild();
        view.setup(game.n, settings.aids.coords);
        eng.post({ type: 'online-start' });
        render();
    }

    function closeRoom() {
        O.closing = true;
        clearTimeout(O.retry);
        if (O.ws) { try { O.ws.close(); } catch {} O.ws = null; }
        eng.post({ type: 'online-stop' });
        Object.assign(O, { isHost: false, role: null, myColor: null, status: 'off', room: null, invites: null, url: null, local: null });
        settings.tab = 'friends'; saveSettings();
        backToOffline();
    }

    // ---------- the host's KataGo works for everyone ----------
    let chain = Promise.resolve();
    const queue = fn => { chain = chain.then(fn).catch(e => console.warn(e)); };

    async function syncOnline() {
        const key = gameKey(), list = game.moves;
        const e = engineMoves;
        if (e && e.key === key && e.list && e.list.length <= list.length && e.list.every((x, i) => x.c === list[i].c && x.v === list[i].v)) {
            for (let j = e.list.length; j < list.length; j++) await eng.cmd(`play ${list[j].c} ${list[j].v}`);
            engineMoves = { key, moves: list.length, list: list.map(x => ({ ...x })) };
        } else {
            await syncEngine();
            engineMoves.list = list.map(x => ({ ...x }));
        }
    }

    function hostWork() {
        if (!engineReady() || !game || !O.room) return;
        const my = epoch, at = k();
        queue(async () => {
            if (my !== epoch || at !== k() || !O.room) return;
            await syncOnline();
            if (O.room.scoring && !game.over) {
                const r = await finalScore();
                send({ t: 'result', k: at, winner: r.winner, result: r.result });
                return;
            }
            if (game.over || analyses[at]) return;
            const tp = letterOf(positions[at].toPlay);
            const a = parseAnalysis(await eng.cmd(`kata-search_analyze ${tp} ownership true rootInfo true`), game.n, tp);
            if (my === epoch) send({ t: 'analysis', k: at, data: a });
        });
    }

    function hostHint(at) {
        if (!engineReady()) return;
        const my = epoch;
        queue(async () => {
            if (my !== epoch || at !== k() || (analyses[at] && analyses[at].deep)) return;
            await syncOnline();
            const a = await deepAnalyze(at);
            if (my === epoch) send({ t: 'analysis', k: at, data: a, deep: true });
        });
    }

    // ---------- the guest ----------
    function startGuest() {
        mode = 'online';
        O.isHost = false;
        try { O.seat = localStorage.getItem('weiqi.seat'); } catch {}
        const m = location.hash.match(/join=([\w-]{16,64})/);
        if (m) { O.status = 'connecting'; connect(guestUrl(), { join: m[1] }); }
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
    function resign() { if (!teacher() && started() && !game.over) send({ t: 'resign' }); }
    function undo() {
        if (!O.room || teacher()) return;
        if (O.room.undoAsk === O.role) send({ t: 'undo-cancel' });
        else if (!O.room.undoAsk && game.moves.some(m => m.c === O.myColor)) send({ t: 'undo-ask' });
    }
    function answerUndo(ok) { send({ t: 'undo-answer', ok }); }
    function clearTeach() { send({ t: 'teach-clear' }); }
    function rematch() { if (O.isHost) send({ t: 'rematch' }); $('over').hidden = true; }

    function requestHint(at) {
        if (!teacher()) return;
        hintPending = at;
        if (O.isHost) hostHint(at); else send({ t: 'hint-request', k: at });
        render();
    }

    function teachStones() {
        if (!O.room || !game) return null;
        return O.room.teach.map(s => ({ i: cur().fromVertex(s.v), c: colorOf(s.c) })).filter(s => s.i != null);
    }

    // ---------- words on the page ----------
    function errorText(why) {
        if (/node/.test(why)) return 'Rooms need Node.js. In Terminal: brew install node';
        if (/cloudflared-missing/.test(why)) return 'Rooms need cloudflared. In Terminal: brew install cloudflared';
        if (/tunnel/.test(why)) return 'Could not open the internet link. Check the connection and try again.';
        if (/stopped/.test(why)) return 'The room stopped. Close it and open a new one.';
        return 'Something went wrong with the room. Close it and try again.';
    }

    function statusText() {
        switch (O.status) {
            case 'starting': return ['Opening the room…', true];
            case 'error': return [errorText(O.why), true];
            case 'connecting': return ['Joining the room…', true];
            case 'denied': return [O.why === 'used' ? 'This invitation was already used. Ask for a new link.' : 'This room is closed.', true];
            case 'closed': return ['The host closed the room.', true];
            case 'replaced': return ['This seat was opened on another device.', true];
            case 'reconnecting': return ['Connection lost. Reconnecting…', true];
            case 'nolink': return ['This board opens from an invitation link.', true];
        }
        if (!O.room || !game) return ['Opening the room…', true];
        if (game.over) return [`${game.over.result}. ${overDetail(game.over)}`.trim(), true];
        if (!O.room.started) return [!O.isHost ? 'Waiting for the game to start' : hostTeaches() ? 'Waiting for both players to open their links' : 'Waiting for your opponent to open the link', true];
        if (O.room.scoring) return ['Both passed. KataGo is counting…', true];
        if (O.room.undoAsk && O.room.undoAsk !== O.role && !teacher()) return [`${roleName(O.room.undoAsk)} asks to take back a move`, true];
        const last = game.moves[k() - 1];
        if (teacher()) return [`${colorName(cur().toPlay)} to play · click the board to suggest a move`, false];
        if (myTurn()) return last && last.v === 'pass' ? ['Your opponent passed. Pass too to end the game and count.', true] : ['Your move', false];
        return ['Your opponent is thinking…', false];
    }

    function turnText() {
        if (!started()) return hostTeaches() ? 'Waiting for the players' : 'Waiting for your opponent';
        if (teacher()) return `${colorName(cur().toPlay)} to play`;
        return myTurn() || (O.sent === k() && letterOf(cur().toPlay) === O.myColor) ? 'Your move' : 'Opponent to play';
    }

    // ---------- clocks ----------
    const mmss = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    function clock(c) {
        const r = O.room; if (!r || r.time.system === 'none') return null;
        const t = r.time, kk = r.clocks[c];
        const e = r.running === c ? r.elapsed + (Date.now() - O.receivedAt) : 0;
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

    function seatName(c) {
        if (O.myColor === c) return 'You';
        const p = seatOf(c);
        if (teacher()) return p ? playerLabel(p.role) : '';
        return 'Opponent';
    }
    function seatOnline(c) { const p = seatOf(c); return !!(p && p.online); }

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
        const box = $('roomBox'), r = O.room;
        let h = '';
        if (r) {
            h += '<div class="seats">';
            for (const c of ['B', 'W']) {
                h += `<div class="seat" data-c="${c}"><i class="chip ${c === 'B' ? 'b' : 'w'}"></i><span class="who">${seatName(c)}</span>`
                    + `<span class="dot ${seatOnline(c) ? 'on' : ''}" title="${seatOnline(c) ? 'Connected' : 'Not connected'}"></span>`
                    + `<span class="clk"><b data-clock="${c}"></b><small data-extra="${c}"></small></span></div>`;
            }
            const tch = r.players.teacher;
            h += `<div class="seat teacher-seat"><span class="brush"></span><span class="who">Teacher</span><span class="dot ${tch.online ? 'on' : ''}"></span>`
                + `<span class="clk"><small>${teacher() ? 'You' : r.hostTeaches ? 'The host' : tch.joined ? 'Joined' : 'Not here'}</small></span></div>`;
            h += '</div>';
            if (r.undoAsk && r.undoAsk !== O.role && !teacher() && !game.over) {
                h += `<div class="ask"><p>${roleName(r.undoAsk)} asks to take back the last move.</p><button type="button" class="small-btn" data-act="undo-yes">Allow</button><button type="button" class="small-btn ghost" data-act="undo-no">Decline</button></div>`;
            }
            if (teacher()) h += '<p class="sub">Click the board to place a teaching stone for the player to move; click it again to take it away. They vanish when a real move is played.</p>';
        }
        if (O.isHost) {
            const inv = O.invites, link = t => O.url && t ? `${O.url}/#join=${t}` : '';
            const joinedOf = who => !!(r && (who === 'teacher' ? r.players.teacher.joined : (r.players.seats.find(p => p.role === who) || {}).joined));
            const colourOf = who => { const p = r && r.players.seats.find(x => x.role === who); return p ? (p.color === 'B' ? ', Black' : ', White') : ''; };
            const row = (label, who, tok) => {
                const joined = joinedOf(who);
                return `<div class="invite"><span>${label}</span>${joined ? '<em>Joined</em>'
                    : link(tok) ? `<button type="button" class="small-btn" data-act="copy" data-link="${esc(link(tok))}">Copy link</button>`
                    : '<em>Preparing…</em>'}</div>`;
            };
            const rows = hostTeaches()
                ? row(`For player 1${colourOf('p1')}`, 'p1', inv && inv.p1) + row(`For player 2${colourOf('p2')}`, 'p2', inv && inv.p2)
                : row('For your opponent', 'opponent', inv && inv.opponent) + row('For a teacher', 'teacher', inv && inv.teacher);
            h += `<div class="invites"><p class="sub">Each link opens once, in one browser.</p>${rows}</div>`;
        }
        box.innerHTML = h;
        renderClocks();
        $('overNew').hidden = !O.isHost;
        $('overNew').textContent = O.isHost ? 'Play again, colours swapped' : 'New game';
    }

    $('roomBox').addEventListener('click', e => {
        const b = e.target.closest('[data-act]'); if (!b) return;
        if (b.dataset.act === 'copy') {
            eng.post({ type: 'copy', text: b.dataset.link });
            b.textContent = 'Copied'; setTimeout(() => { if (b.isConnected) b.textContent = 'Copy link'; }, 1600);
        } else if (b.dataset.act === 'undo-yes') answerUndo(true);
        else if (b.dataset.act === 'undo-no') answerUndo(false);
    });

    function renderButtons() {
        const tch = teacher(), over = !game || game.over;
        $('hintBtn').disabled = !tch || !started() || over;
        $('passBtn').disabled = !myTurn();
        $('undoBtn').disabled = tch || !started() || over || !(O.room.undoAsk === O.role || (!O.room.undoAsk && game.moves.some(m => m.c === O.myColor)));
        $('undoBtn').textContent = O.room && O.room.undoAsk === O.role ? 'Asked…' : 'Undo';
        const rb = $('resignBtn');
        if (!rb.classList.contains('armed')) rb.textContent = tch ? 'Clear' : 'Resign';
        rb.disabled = tch ? !(O.room && O.room.teach.length) : (!started() || over);
    }

    // ---------- the form to open a room ----------
    function renderForm() {
        const s = settings.online, t = s.time;
        document.querySelectorAll('.seg[data-osetting]').forEach(seg => seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', String(s[seg.dataset.osetting]) === b.dataset.v)));
        $('timeSystem').value = t.system;
        for (const [id, key] of [['tMain', 'main'], ['tPeriods', 'periods'], ['tPeriod', 'period'], ['tStones', 'stones'], ['tCPeriod', 'cperiod'], ['tInc', 'inc']]) $(id).value = t[key];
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
        settings.online[key] = key === 'color' ? b.dataset.v : +b.dataset.v;
        saveSettings(); renderForm();
    }));
    $('timeSystem').onchange = e => { settings.online.time.system = e.target.value; saveSettings(); renderForm(); };
    for (const [id, key, lo, hi] of [['tMain', 'main', 0, 180], ['tPeriods', 'periods', 1, 30], ['tPeriod', 'period', 5, 300], ['tStones', 'stones', 1, 50], ['tCPeriod', 'cperiod', 1, 30], ['tInc', 'inc', 0, 120]]) {
        $(id).onchange = e => { const v = Math.min(hi, Math.max(lo, +e.target.value || lo)); settings.online.time[key] = v; saveSettings(); renderForm(); };
    }
    $('openRoom').onclick = openRoom;
    $('closeRoom').onclick = e => arm(e.currentTarget, 'Close it for everyone?', closeRoom);
    renderForm();

    return {
        get role() { return O.role; }, get myColor() { return O.myColor; }, get teacher() { return teacher(); },
        started, myTurn, click, pass, resign, undo, rematch, clearTeach, requestHint, teachStones,
        statusText, turnText, renderPanel, renderButtons, startGuest,
        engineReady: () => { engineMoves = null; hostWork(); },
    };
})();
