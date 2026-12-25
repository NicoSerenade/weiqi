// Weiqi online: a room on this Mac (host) that friends join from a link in their browser.
// Every link lets one person in. Inside, each one chooses Black, White or teacher, and can change without leaving.
// Or the host plays KataGo alone, as always, and teachers watch from a link ("sharing"):
// the game stays on this Mac, and the room only mirrors it.
// The host's KataGo reads every position and sends what it sees to everyone; only teachers get its suggestions.
'use strict';

const Online = (() => {
    const O = {
        isHost: false, myColor: null, status: 'off', why: '',
        room: null, receivedAt: 0, url: null, local: null,
        ws: null, retry: null, seat: null, created: false, closing: false, sent: -1, overShown: false,
        sharing: false, sharedGame: '', sharedLooks: [], hintFor: -1,
    };

    const send = obj => { if (O.ws && O.ws.readyState === 1) O.ws.send(JSON.stringify(obj)); };
    const started = () => !!(O.room && O.room.started);
    const teacher = () => !!(O.room && O.room.you.teacher);
    const seatOf = c => O.room && O.room.seats[c];
    const others = () => (O.room ? O.room.people.filter(p => p.id !== O.room.you.id) : []);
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
        else if (evt.state === 'public') { O.url = evt.url.replace(/\/$/, ''); render(); }
        else if (evt.state === 'error') { O.status = 'error'; O.why = evt.why || ''; render(); }
        else if (evt.state === 'stopped' && (mode === 'online' || O.sharing) && !O.closing) { O.status = 'error'; O.why = 'stopped'; render(); }
    };

    function onMsg(m) {
        switch (m.t) {
            case 'welcome':
                O.status = 'ready';
                if (O.isHost && !O.created) { const g = Study.parkedGame || game; O.created = true; send(O.sharing ? { t: 'create', vsAI: true, n: g.n, hostColor: g.human } : { t: 'create', hostColor: settings.online.color, ...boardMessage() }); }
                if (settings.online.name) send({ t: 'name', name: settings.online.name });
                O.sharedGame = ''; O.sharedLooks = []; // send the game again after a lost connection
                break;
            case 'seat':
                O.seat = m.secret;
                try { localStorage.setItem('weiqi.seat', m.secret); } catch {}
                history.replaceState(null, '', location.pathname); // the link has done its job
                break;
            case 'denied':
                O.status = 'denied'; O.why = m.why;
                if (!O.isHost && m.why !== 'used' && m.why !== 'full') { try { localStorage.removeItem('weiqi.seat'); } catch {} }
                break;
            case 'closed': O.status = 'closed'; break;
            case 'replaced': O.status = 'replaced'; break;
            case 'invite': eng.post({ type: 'copy', text: `${O.url}/#join=${m.token}` }); return;
            case 'state': if (O.sharing) { O.room = m; break; } applyState(m); return;
            case 'analysis': {
                if (O.sharing) return; // it came from here
                if (!game || m.k > k()) return;
                const old = analyses[m.k];
                if (!old || m.deep || !old.deep) analyses[m.k] = Object.assign(m.data, { deep: !!m.deep });
                if (m.deep && hintPending === m.k) hintPending = -1;
                break;
            }
            case 'hint-request': if (O.sharing) shareHint(m.k); else if (O.isHost) hostHint(m.k); return;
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
        const taught = teacher(), had = O.room && O.room.you.role;
        O.room = m; O.receivedAt = Date.now();
        O.myColor = m.you.color;
        if (had !== m.you.role) { hintAt = -1; hintPending = -1; O.sent = -1; }
        if (taught && !m.you.teacher && !O.isHost) analyses.forEach(a => { a.moves = []; a.passB = null; }); // players don't keep the hints
        if (O.isHost && m.you.role && settings.online.color !== m.you.role) { settings.online.color = m.you.role; saveSettings(); }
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
        if (O.isHost) hostWork();
        render();
    }

    function overDetail(over) {
        const counted = over.counted ? ' Counted with Chinese rules.' : '';
        const me = O.room.you.id, p = over.players || {}; // whoever played it, even if they changed seats since
        if (!over.winner || O.room.vsAI || (p.B !== me && p.W !== me)) return counted.trim();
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

    function openRoom() {
        if (!eng.native || mode === 'online') return;
        if (O.sharing) stopSharing();
        Object.assign(O, { isHost: true, myColor: null, status: 'starting', why: '', room: null, url: null, local: null, created: false, closing: false, sent: -1, overShown: false });
        mode = 'online';
        epoch++; hintAt = -1; hintPending = -1; botThinking = false; engineMoves = null;
        $('over').hidden = true;
        const s = settings.online;
        game = { n: s.size, komi: s.handicap >= 2 ? 0.5 : 7.5, human: s.color === 'W' ? 'W' : 'B', setup: handicapPoints(s.size, s.handicap), moves: [], over: null };
        analyses = [];
        rebuild();
        view.setup(game.n, settings.aids.coords);
        eng.post({ type: 'online-start' });
        render();
    }

    function shutRoom() {
        O.closing = true;
        clearTimeout(O.retry);
        if (O.ws) { const ws = O.ws; O.ws = null; try { ws.close(); } catch {} }
        eng.post({ type: 'online-stop' });
        Object.assign(O, { isHost: false, myColor: null, status: 'off', room: null, url: null, local: null, sharing: false });
    }

    function closeRoom() {
        shutRoom();
        settings.tab = 'friends'; saveSettings();
        backToOffline();
    }

    // ---------- alone against KataGo, with a teacher watching ----------
    function startSharing() {
        if (!eng.native || mode !== 'offline' || O.sharing || !game) return;
        Object.assign(O, { isHost: true, sharing: true, status: 'starting', why: '', room: null, url: null, local: null, created: false, closing: false, sharedGame: '', sharedLooks: [], hintFor: -1 });
        eng.post({ type: 'online-start' });
        render();
    }
    function stopSharing() { shutRoom(); render(); }

    // Runs after every render: sends whatever changed in the game, and what KataGo saw
    function share() {
        renderTeacherBox();
        if (!O.sharing || !O.created || !O.ws || O.ws.readyState !== 1 || !game) return;
        const o = game.over, resigned = o && (o.resigned || /resigned/.test(o.detail || ''));
        const msg = {
            t: 'sync', n: game.n, komi: game.komi, setup: game.setup, moves: game.moves, hostColor: game.human,
            over: o ? { result: o.result + (resigned ? ' by resignation' : ''), counted: /Counted/.test(o.detail || '') } : null,
        };
        const sig = JSON.stringify(msg);
        if (sig !== O.sharedGame) { O.sharedGame = sig; send(msg); }
        for (let j = Math.max(0, k() - 2); j <= k(); j++) {
            const a = analyses[j];
            if (a && O.sharedLooks[j] !== a) { O.sharedLooks[j] = a; send({ t: 'analysis', k: j, data: a, deep: !!a.deep }); }
        }
    }

    // The teacher asks for a hint: the answer goes to the teacher, without showing it on this board
    function shareHint(at) {
        if (at !== k() || !isHumanTurn() || !engineReady() || O.hintFor === at || (analyses[at] && analyses[at].deep)) return;
        const my = epoch;
        O.hintFor = at;
        deepAnalyze(at).then(a => { if (my === epoch) analyses[at] = a; }).catch(engineError)
            .finally(() => { O.hintFor = -1; render(); });
    }

    function renderTeacherBox() {
        const on = O.sharing, here = others().filter(p => p.online && p.id !== 'ai'), left = others().some(p => !p.online);
        const names = here.map(p => p.name).join(', ');
        $('teacherNote').textContent = !on ? 'A teacher opens a link, watches this game and places teaching stones on the board. You can invite up to five.'
            : O.status === 'error' ? (/stopped/.test(O.why) ? 'The link stopped working. Stop sharing and invite again.' : errorText(O.why))
            : here.length ? 'Stones with a vermilion edge are theirs. They vanish when a real move is played.'
            : left ? 'Your teacher left. The same browser can come back, or copy a new link.'
            : 'Each link lets one teacher in. You can keep playing meanwhile.';
        $('teacherLink').hidden = !on || O.status === 'error';
        $('teacherHere').textContent = here.length ? `Here: ${names}` : 'For a teacher';
        $('copyTeacher').hidden = !O.url;
        $('teacherState').hidden = !!O.url;
        const b = $('inviteTeacher');
        if (!b.classList.contains('armed')) b.textContent = on ? 'Stop sharing' : 'Invite a teacher';
    }

    // Every click makes a new link, for one more person
    function copyLink(e) {
        const b = e.currentTarget;
        send({ t: 'invite' });
        b.textContent = 'Copied'; clearTimeout(b._c); b._c = setTimeout(() => { b.textContent = 'Copy a link'; }, 1600);
    }
    $('copyTeacher').onclick = copyLink;
    $('copyInvite').onclick = copyLink;
    $('inviteTeacher').onclick = e => {
        if (!O.sharing) startSharing();
        else if (others().some(p => p.online && p.id !== 'ai')) arm(e.currentTarget, 'The link will stop. Sure?', stopSharing);
        else stopSharing();
    };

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
        if (m) { O.status = 'connecting'; connect(guestUrl(), { join: m[1], seat: O.seat }); } // someone who comes back with a used link keeps their place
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
        if (!teacher()) return;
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
        if (/tunnel/.test(why)) return 'Could not open the internet link. Check the connection and try again.';
        if (/stopped/.test(why)) return 'The room stopped. Close it and open a new one.';
        return 'Something went wrong with the room. Close it and try again.';
    }

    function statusText() {
        switch (O.status) {
            case 'starting': return ['Opening the room…', true];
            case 'error': return [errorText(O.why), true];
            case 'connecting': return ['Joining the room…', true];
            case 'denied': return [O.why === 'used' ? 'This invitation was already used. Ask for a new link.' : O.why === 'full' ? 'The room is full. Try again when someone leaves.' : 'This room is closed.', true];
            case 'closed': return ['The host closed the room.', true];
            case 'replaced': return ['This seat was opened on another device.', true];
            case 'reconnecting': return ['Connection lost. Reconnecting…', true];
            case 'nolink': return ['This board opens from an invitation link.', true];
        }
        if (!O.room || !game) return ['Opening the room…', true];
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
        if (myTurn()) return last && last.v === 'pass' ? ['Your opponent passed. Pass too to end the game and count.', true] : [!k() && O.room.time.system !== 'none' ? 'Your move · the clock starts when you play' : 'Your move', false];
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
        $('roleRow').hidden = !!(r && r.vsAI);
        document.querySelectorAll('#roleSeg button').forEach(b => {
            const v = b.dataset.v, s = v === 'T' ? null : seatOf(v), taken = !!(s && s.online && s.id !== you.id);
            b.classList.toggle('on', !!you && you.role === v);
            b.disabled = taken;
            b.title = taken ? `${s.name} is playing ${colorName(v)}` : '';
        });
        $('roleNote').textContent = !r || r.vsAI ? '' : you.role ? 'You can change at any time. Only teachers see KataGo\'s hints.' : 'Choose to begin. Only teachers see KataGo\'s hints.';
        if (document.activeElement !== $('myName')) $('myName').value = settings.online.name;
        $('myName').placeholder = you ? (r.people.find(p => p.id === you.id) || {}).name || '' : '';

        // the host's links and the next game
        $('copyInvite').hidden = !O.url; $('inviteState').hidden = !!O.url;
        $('peopleCount').textContent = r ? `${r.people.filter(p => p.online).length} of ${r.max} here` : '';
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
        $('undoBtn').disabled = tch || !started() || over || !O.myColor || !(O.room.undoAsk === O.myColor || (!O.room.undoAsk && game.moves.some(m => m.c === O.myColor)));
        $('undoBtn').textContent = O.myColor && O.room && O.room.undoAsk === O.myColor ? 'Asked…' : 'Undo';
        const rb = $('resignBtn');
        if (!rb.classList.contains('armed')) rb.textContent = tch ? 'Clear' : 'Resign';
        rb.disabled = tch ? !(O.room && O.room.teach.length) : (!started() || over || !O.myColor);
    }

    // ---------- the form to open a room ----------
    function renderForm() {
        const s = settings.online, t = s.time, inRoom = mode === 'online', b = $('openRoom');
        $('roomFormTitle').textContent = inRoom ? 'Next game' : 'Open a room';
        $('roomFormNote').textContent = inRoom ? 'Everyone stays in the room, in the same seats.' : 'Friends join from a link in any browser. Inside, each one chooses to play or to be a teacher, and can change between games.';
        if (!b.classList.contains('armed')) b.textContent = inRoom ? 'Start a new game' : 'Open the room';
        b.disabled = inRoom && !O.room;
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
    $('openRoom').onclick = e => {
        if (mode !== 'online') openRoom();
        else if (game && game.moves.length && !game.over) arm(e.currentTarget, 'This ends the game. Again?', newRoomGame);
        else newRoomGame();
    };
    $('roleSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) chooseRole(b); });
    $('myName').onchange = e => { settings.online.name = e.target.value.trim().slice(0, 20); saveSettings(); send({ t: 'name', name: settings.online.name }); };
    $('myName').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
    $('closeRoom').onclick = e => arm(e.currentTarget, 'Close it for everyone?', closeRoom);
    renderForm();

    return {
        get myColor() { return O.myColor; }, get teacher() { return teacher(); },
        // whose moves the teacher follows when the other side is KataGo
        get student() { const s = O.room && O.room.vsAI && O.room.seats; return s ? (s.B.id === 'host' ? 'B' : 'W') : null; },
        share, startSharing, stopSharing,
        started, myTurn, click, pass, resign, undo, rematch, clearTeach, requestHint, teachStones,
        statusText, turnText, renderForm, renderPanel, renderButtons, startGuest,
        engineReady: () => { engineMoves = null; hostWork(); },
    };
})();
