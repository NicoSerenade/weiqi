// Games as SGF files, from the sites people play on and back. Run: node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const ctx = vm.createContext({ TextDecoder, console });
vm.runInContext(['rules', 'record'].map(f => fs.readFileSync(new URL(`../app/${f}.js`, import.meta.url), 'utf8')).join('\n') + '\n;this.F = GameFile;', ctx);
const F = ctx.F, plain = x => JSON.parse(JSON.stringify(x));
const moves = r => r.moves.map(m => m.c + m.v).join(' ');

test('a game as OGS writes it, with comments, branches and clocks', () => {
    const r = F.read(`(;FF[4]CA[UTF-8]GM[1]DT[2026-12-20]PC[OGS: https://online-go.com/game/1]GN[Friendly]PB[ana]PW[beto]BR[12k]WR[11k]TM[600]OT[5x30 byo-yomi]RE[W+R]SZ[9]KM[5.5]RU[Japanese]C[hi \\] there; (x]
;B[ee]BL[598]C[beto: hola :) [15k\\]]
(;W[ce];B[tt](;W[ge])(;W[aa]))(;W[cc];B[gg]))`);
    assert.equal(moves(r), 'BE5 WC5 Bpass WG5');
    assert.deepEqual([r.n, r.komi, r.rules, r.first, r.over.result, r.names.B, r.cut], [9, 5.5, 'japanese', 'B', 'White wins by resignation', 'ana', false]);
    assert.equal(r.positions.length, 5);
});
test('handicap: White goes first', () => {
    const r = F.read('(;GM[1]SZ[19]HA[2]KM[0.5]AB[pd][dp];W[dd];B[pp])');
    assert.deepEqual(plain(r.setup), ['Q16', 'D4']); assert.equal(r.first, 'W'); assert.equal(moves(r), 'WD16 BQ4');
});
test('komi in hundredths, or counted in stones', () => {
    for (const [km, x] of [['375', 7.5], ['3.75', 7.5], ['650', 6.5], ['6.5', 6.5], ['0', 0], ['7.50', 7.5], ['', 7.5], ['-5.5', -5.5]]) assert.equal(F.read(`(;SZ[9]KM[${km}];B[aa])`).komi, x, km);
});
test('results', () => {
    const say = re => F.read(`(;SZ[9]RE[${re}];B[aa])`).over.result;
    assert.deepEqual(['B+3.5', 'W+Resign', 'B+T', '0', '?', 'W+', 'W+0.50'].map(say), ['Black wins by 3.5', 'White wins by resignation', 'Black wins on time', 'A draw', 'End of the record', 'White wins', 'White wins by 0.5']);
});
test('a move the board can\'t follow ends the record there', () => {
    const r = F.read('(;SZ[9];B[aa];W[bb];B[aa];W[cc])');
    assert.equal(r.moves.length, 2); assert.equal(r.positions.length, 3); assert.equal(r.cut, true);
});
test('captures, and the same colour twice', () => {
    const r = F.read('(;SZ[9];W[aa];B[ab];B[ba];W[ee])');
    assert.equal(r.moves.length, 4); assert.equal(r.positions[3].grid[0], 0); assert.equal(r.positions[2].toPlay, 1);
});
test('what is not a game of Go is refused', () => {
    for (const s of ['', 'hello', '[Event "x"] 1. e4 e5', '(;GM[2]SZ[8];B[aa])', '(;SZ[25];B[aa])', '(;SZ[19:13];B[aa])', '(;SZ[19])']) assert.throws(() => F.read(s), undefined, s);
});
test('a Chinese file keeps its names', () => {
    const bytes = Buffer.concat([Buffer.from('(;SZ[9]CA[gb2312]PB['), Buffer.from([0xbf, 0xc2, 0xbd, 0xe0]), Buffer.from('];B[ee])')]);
    assert.equal(F.read(F.decode(bytes)).names.B, '柯洁');
});
test('written and read again, the game is the same', () => {
    const a = F.read('(;SZ[13]HA[2]AB[jd][dj]KM[0.5]PB[a\\]b\\\\]RE[B+12.5];W[gg];B[];W[aa];B[mm])'), b = F.read(F.write(a));
    assert.deepEqual(plain({ ...a, positions: 0 }), plain({ ...b, positions: 0 }));
    assert.match(F.write({ ...a, over: { result: 'White wins', detail: 'By resignation.' } }), /RE\[W\+R\]/);
    const empty = F.read('(;SZ[9]AW[ee]AB[dd]PL[W])');
    assert.equal(F.read(F.write(empty)).first, 'W');
});
