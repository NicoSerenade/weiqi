// The room server: links, roles, KataGo in a seat, take-backs, and who gets KataGo's suggestions.
// Run: node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SECRET = 'x'.repeat(64), here = p => fileURLToPath(new URL(p, import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Person {
    constructor(port, hello) {
        this.log = [];
        this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        this.ws.onopen = () => this.send({ t: 'hello', ...hello });
        this.ws.onmessage = e => this.log.push(JSON.parse(e.data));
    }
    send(m) { this.ws.send(JSON.stringify(m)); }
    last(t) { return this.log.filter(m => m.t === t).at(-1); }
    get state() { return this.last('state'); }
    async until(ok, what) { for (let i = 0; i < 200; i++) { try { if (ok(this.state, this)) return this.state; } catch {} await sleep(10); } assert.fail('never happened: ' + what); }
}

const MOVES = [{ c: 'B', v: 'C3' }, { c: 'W', v: 'G7' }];
async function room(t, create = {}) {
    const p = spawn(process.execPath, [here('../server/server.mjs')], { env: { WEIQI_WEB: here('../app'), WEIQI_HOST_SECRET: SECRET }, stdio: ['pipe', 'pipe', 'inherit'] });
    const people = [];
    t.after(() => { people.forEach(x => x.ws.close()); p.kill(); });
    const port = await new Promise(r => p.stdout.on('data', d => { const m = /READY (\d+)/.exec(d); if (m) r(+m[1]); }));
    const add = hello => { const x = new Person(port, hello); people.push(x); return x; };
    const host = add({ seat: SECRET });
    await host.until((s, x) => x.last('welcome'), 'welcome');
    host.send({ t: 'create', n: 9, komi: 7.5, setup: [], hostColor: 'B', moves: MOVES, over: null, ...create });
    await host.until(s => s, 'state');
    const invite = async role => {
        const n = host.log.filter(m => m.t === 'invite').length;
        host.send({ t: 'invite' });
        await host.until((s, x) => x.log.filter(m => m.t === 'invite').length > n, 'invite');
        const token = host.last('invite').token, x = add({ join: token });
        x.token = token;
        await x.until(s => s, 'guest state');
        if (role) { x.send({ t: 'role', role }); await x.until(s => s.you.role === role, 'role'); }
        return x;
    };
    const kata = v => host.send({ t: 'ai-move', k: host.state.game.moves.length, rev: host.state.rev, v });
    return { host, invite, add, port, kata };
}
const LOOK = { moves: [{ v: 'E5', order: 0, visits: 9, leadB: 1, winB: 0.6 }], leadB: 1, winB: 0.6, passB: -8, own: null };

test('the room opens on the game that was going on, with KataGo in its seat', async t => {
    const { host } = await room(t);
    const s = host.state;
    assert.deepEqual(s.game.moves, MOVES);
    assert.equal(s.you.color, 'B'); assert.equal(s.ai, 'W'); assert.equal(s.started, true); assert.equal(s.you.help, true);
});
test('the host watches as a teacher while a guest plays KataGo', async t => {
    const { host, invite, kata } = await room(t);
    const guest = await invite();
    assert.equal(guest.state.you.role, null); assert.equal(guest.state.you.help, false);
    guest.send({ t: 'role', role: 'B' }); await sleep(60);
    assert.equal(guest.state.you.role, null, 'a seat in use is not for the taking');
    host.send({ t: 'role', role: 'T' });
    await guest.until(s => !s.started, 'seat free');
    guest.send({ t: 'role', role: 'B' });
    await host.until(s => s.started && s.seats.B.id !== 'host' && s.ai === 'W', 'guest seated');
    guest.send({ t: 'move', v: 'E5' });
    await host.until(s => s.game.moves.length === 3, 'move');
    guest.send({ t: 'ai-move', k: 3, rev: host.state.rev, v: 'E4' }); await sleep(60);
    assert.equal(host.state.game.moves.length, 3, 'only the host answers for KataGo');
    kata('E6');
    await guest.until(s => s.game.moves.length === 4, 'KataGo');
    guest.send({ t: 'hint-request', k: 4 });
    await host.until((s, x) => x.last('hint-request'), 'the player may ask for a hint');
    guest.send({ t: 'undo-ask' });
    await host.until(s => s.game.moves.length === 2 && !s.undoAsk, 'KataGo lets take back at once');
    guest.send({ t: 'move', v: 'D4' });
    await host.until(s => s.game.moves.length === 3, 'move');
    host.send({ t: 'ai-move', k: 3, rev: host.state.rev - 1, v: 'E6' }); await sleep(60);
    assert.equal(host.state.game.moves.length, 3, 'an answer to the old board does not count');
    kata('resign');
    await guest.until(s => s.game.over && s.game.over.winner === 'B', 'resigned');
});
test('a friend takes KataGo\'s place, and then no player gets its suggestions', async t => {
    const { host, invite, kata } = await room(t);
    const friend = await invite('W'), teacher = await invite('T');
    await host.until(s => s.ai === null && s.started, 'friend seated');
    assert.equal(host.state.you.help, false);
    host.send({ t: 'analysis', k: 2, data: LOOK });
    await teacher.until((s, x) => x.last('analysis').data.moves.length === 1, 'the teacher sees it');
    await friend.until((s, x) => x.last('analysis'), 'score');
    assert.deepEqual(friend.last('analysis').data.moves, []);
    friend.send({ t: 'hint-request', k: 2 }); await sleep(60);
    assert.equal(host.last('hint-request'), undefined);
    host.send({ t: 'move', v: 'E5' });
    await friend.until(s => s.game.moves.length === 3, 'move');
    kata('E6'); await sleep(60);
    assert.equal(host.state.game.moves.length, 3, 'KataGo has no seat');
    host.send({ t: 'ai-seat', role: 'W' }); await sleep(60);
    assert.equal(host.state.ai, null, 'it cannot push anyone out');
    friend.send({ t: 'ai-seat', role: 'B' });
    friend.ws.close();
    await host.until(s => !s.seats.W.online, 'left');
    host.send({ t: 'ai-seat', role: 'W' });
    await host.until(s => s.ai === 'W', 'KataGo takes the empty seat');
    host.send({ t: 'role', role: 'W' });
    await host.until(s => s.you.color === 'W' && s.ai === 'B', 'changing sides with KataGo');
    host.send({ t: 'ai-seat', role: null });
    await host.until(s => s.ai === null && !s.started, 'KataGo out');
});
test('two people: take-backs need the other player, and a new game keeps the seats', async t => {
    const { host, invite } = await room(t);
    const friend = await invite('W');
    host.send({ t: 'undo-ask' });
    await friend.until(s => s.undoAsk === 'B', 'asked');
    assert.equal(friend.state.game.moves.length, 2);
    friend.send({ t: 'undo-answer', ok: true });
    await host.until(s => s.game.moves.length === 0, 'taken back');
    const n = host.state.number;
    friend.send({ t: 'new-game', n: 19 });
    host.send({ t: 'new-game', n: 13, handicap: 0, setup: [], time: { system: 'fischer', main: 60e3, inc: 5e3 } });
    await friend.until(s => s.game.n === 13 && s.number === n + 1 && s.you.color === 'W' && s.time.system === 'fischer', 'new game');
});
test('one link lets everyone in, up to seven people, and each keeps their place', async t => {
    const { host, invite, add } = await room(t);
    const friend = await invite('W'), others = [];
    for (let i = 0; i < 5; i++) { others.push(add({ join: friend.token })); await others[i].until(s => s, 'in with the same link'); }
    await host.until(s => s.people.length === 7 && s.people.every(p => p.online), 'seven people');
    host.send({ t: 'invite' });
    await host.until((s, x) => x.log.filter(m => m.t === 'invite').length === 2, 'the link again');
    assert.equal(host.last('invite').token, friend.token);

    const eighth = add({ join: friend.token });
    await eighth.until((s, x) => x.last('denied'), 'denied');
    assert.equal(eighth.last('denied').why, 'full');

    // the link again, from the same browser: the same person, in the same seat, even in a full room
    friend.ws.close();
    await host.until(s => !s.seats.W.online, 'left');
    const back = add({ join: friend.token, seat: friend.last('seat').secret });
    await back.until(s => s.you.color === 'W' && s.people.length === 7, 'back in the seat');

    // a player who is away keeps the seat; someone else who left makes room
    others[0].ws.close();
    await host.until(s => s.people.filter(p => p.online).length === 6, 'one left');
    const late = add({ join: friend.token });
    await late.until(s => s.people.length === 7 && s.people.every(p => p.online), 'the freed place');
});
test('a wrong link lets nobody in', async t => {
    const { host, add } = await room(t);
    const thief = add({ join: 'x'.repeat(24) });
    await thief.until((s, x) => x.last('denied'), 'denied');
    assert.equal(thief.last('denied').why, 'old');
    assert.equal(host.state.people.length, 1);
});
test('a finished or half-counted game arrives as it is, and bad moves are left out', async t => {
    const a = await room(t, { over: { result: 'White wins by 3.5', counted: true } });
    assert.equal(a.host.state.game.over.result, 'White wins by 3.5');
    const b = await room(t, { moves: [...MOVES, { c: 'B', v: 'pass' }, { c: 'W', v: 'pass' }] });
    assert.equal(b.host.state.scoring, true); assert.equal(b.host.state.game.moves.length, 4);
    const c = await room(t, { moves: [...MOVES, { c: 'B', v: 'G7' }, { c: 'W', v: 'A1' }] });
    assert.equal(c.host.state.game.moves.length, 2);
});
test('KataGo\'s view of a game goes to everyone, but only once it is over', async t => {
    const { host, invite } = await room(t);
    const friend = await invite('W');
    friend.send({ t: 'review-ask', k: 1 });
    host.send({ t: 'review-look', k: 1, number: host.state.number, data: LOOK }); await sleep(60);
    assert.equal(host.last('review-ask'), undefined, 'not while playing');
    assert.equal(friend.last('review-look'), undefined, 'not while playing');
    host.send({ t: 'resign' });
    await friend.until(s => s.game.over, 'over');
    friend.send({ t: 'review-ask', k: 1 });
    await host.until((s, x) => x.last('review-ask').k === 1, 'asked');
    friend.send({ t: 'review-look', k: 1, number: host.state.number, data: LOOK }); await sleep(60);
    assert.equal(friend.last('review-look'), undefined, 'only the host answers');
    host.send({ t: 'review-look', k: 1, number: host.state.number, data: LOOK });
    await friend.until((s, x) => x.last('review-look').data.moves.length === 1, 'answered');
    friend.send({ t: 'review-ask', k: 1 });
    await friend.until((s, x) => x.log.filter(m => m.t === 'review-look').length === 2, 'known already');
    assert.equal(host.log.filter(m => m.t === 'review-ask').length, 1);
    host.send({ t: 'rematch' });
    await friend.until(s => !s.game.over, 'next game');
    host.send({ t: 'review-look', k: 0, number: host.state.number - 1, data: LOOK }); friend.send({ t: 'review-ask', k: 0 }); await sleep(60);
    assert.equal(friend.log.filter(m => m.t === 'review-look').length, 2, 'closed again');
});
test('only the board is served', async t => {
    const { port } = await room(t);
    const get = p => fetch(`http://127.0.0.1:${port}${p}`).then(r => r.status);
    assert.equal(await get('/'), 200);
    for (const p of ['/%2e%2e/server/server.mjs', '/..%2fbuild.sh']) assert.equal(await get(p), 404);
});
