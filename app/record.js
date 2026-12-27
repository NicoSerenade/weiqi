// Games as files: reads and writes SGF, the format every Go site and program shares.
'use strict';

const GameFile = (() => {
    const RULES = [[/jap/i, 'japanese'], [/kor/i, 'korean'], [/aga/i, 'aga'], [/nz|zealand/i, 'new-zealand'], [/tromp/i, 'tromp-taylor'], [/chin|cn|goe|ing/i, 'chinese']];

    // Old files come in the alphabets of their time: the file itself says which (CA), when it isn't UTF-8
    function decode(bytes) {
        try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {}
        const plain = new TextDecoder('latin1').decode(bytes), says = (/CA\[([^\]]+)\]/.exec(plain) || [])[1];
        for (const name of [says, 'gb18030']) { try { if (name) return new TextDecoder(name.trim()).decode(bytes); } catch {} }
        return plain;
    }

    // The nodes of the main line: the first game of the file, taking the first branch wherever it splits
    function mainLine(text) {
        const nodes = [];
        let i = text.search(/\(\s*;/), node = null, id = '';
        if (i < 0) throw new Error('not a game');
        for (; i < text.length; i++) {
            const ch = text[i];
            if (ch === ')') break;
            if (ch === ';') { nodes.push(node = {}); id = ''; }
            else if (/[A-Za-z]/.test(ch)) {
                let name = '';
                while (/[A-Za-z]/.test(text[i] || '')) name += text[i++];
                id = name.replace(/[a-z]/g, ''); i--;
            } else if (ch === '[') {
                let v = '';
                for (i++; i < text.length && text[i] !== ']'; i++) { if (text[i] === '\\') i++; v += text[i] || ''; }
                if (node && id) (node[id] = node[id] || []).push(v);
            }
        }
        return nodes;
    }

    function readResult(re) {
        const m = /^\s*([BW])\s*\+\s*(.*?)\s*$/i.exec(re || '');
        if (m) {
            const c = m[1].toUpperCase(), who = c === 'B' ? 'Black' : 'White', how = m[2];
            const by = /^r/i.test(how) ? ' by resignation' : /^t/i.test(how) ? ' on time' : /^f/i.test(how) ? ' by forfeit' : /^[\d.]+$/.test(how) && +how ? ` by ${+how}` : '';
            return { winner: c, result: `${who} wins${by}`, detail: '' };
        }
        if (/^\s*(0|draw|jigo)/i.test(re || '')) return { winner: null, result: 'A draw', detail: '' };
        return { winner: null, result: 'End of the record', detail: '' };
    }

    // Komi as KataGo takes it, in halves. Some servers write it in hundredths, or count it in stones (3.75 is 7.5 points).
    function readKomi(s, setup) {
        let x = parseFloat(s);
        if (!Number.isFinite(x)) return setup ? 0.5 : 7.5;
        if (Math.abs(x) > 100) x /= 100;
        if (Math.abs(x) % 0.5) x *= 2;
        return Math.max(-150, Math.min(150, Math.round(x * 2) / 2));
    }

    // A record: { n, komi, rules, setup, white, first, moves: [{ c, v }], over, names, human, cut }
    // and its positions, one after each move. cut: the file goes on, but the board can't follow it.
    function read(text) {
        const nodes = mainLine(text), root = Object.assign({}, ...nodes.slice(0, 2).reverse()), one = id => (root[id] || [''])[0].trim();
        if (one('GM') && one('GM') !== '1') throw new Error('other game');
        const [w, h] = (one('SZ') || '19').split(':').map(Number);
        if (!Number.isInteger(w) || (h && h !== w) || w < 5 || w > 19) throw new Error('size');
        const board = new Position(w);
        const at = s => {
            const x = s.charCodeAt(0) - 97, y = s.charCodeAt(1) - 97;
            return s.length === 2 && x >= 0 && y >= 0 && x < w && y < w ? board.toVertex(y * w + x) : null;
        };
        const move = s => (s.trim() === '' || s.trim() === 'tt' && w <= 19 ? 'pass' : at(s.trim()));
        const points = list => (list || []).flatMap(s => { // 'dd', or a whole rectangle 'aa:cc'
            const [a, b] = s.trim().split(':'), out = [];
            if (!b) return at(a) ? [at(a)] : [];
            for (let x = a.charCodeAt(0); x <= b.charCodeAt(0); x++) for (let y = a.charCodeAt(1); y <= b.charCodeAt(1); y++) { const v = at(String.fromCharCode(x, y)); if (v) out.push(v); }
            return out;
        });

        const setup = new Set(), white = new Set(), moves = [];
        let cut = false;
        for (const nd of nodes) {
            if (nd.AB || nd.AW || nd.AE) {
                if (moves.length) { cut = true; break; } // stones put down by hand in the middle of the game
                for (const v of points(nd.AE)) { setup.delete(v); white.delete(v); }
                for (const v of points(nd.AB)) { white.delete(v); setup.add(v); }
                for (const v of points(nd.AW)) { setup.delete(v); white.add(v); }
            }
            const bad = ['B', 'W'].some(c => { if (!nd[c]) return false; const v = move(nd[c][0]); if (v) moves.push({ c, v }); return !v; });
            if (bad) { cut = true; break; }
        }
        if (!moves.length && !setup.size && !white.size) throw new Error('empty');
        const pl = /^\s*(b|w|1|2)/i.exec(one('PL')), turn = pl ? (/[b1]/i.test(pl[1]) ? 'B' : 'W') : setup.size > 1 && !white.size ? 'W' : 'B';
        const rec = {
            n: w, komi: readKomi(one('KM'), setup.size > 1), rules: (RULES.find(([re]) => re.test(one('RU'))) || [])[1] || (/^6\.5/.test(one('KM')) ? 'japanese' : 'chinese'),
            setup: [...setup], white: [...white], first: moves.length ? moves[0].c : turn, moves, human: null,
            names: { B: one('PB').slice(0, 40), W: one('PW').slice(0, 40) }, over: readResult(one('RE')), cut,
        };
        const all = replay(rec);
        if (all.length <= moves.length) { rec.moves = moves.slice(0, all.length - 1); rec.cut = true; }
        rec.positions = all;
        return rec;
    }

    // The board after each move, as far as the moves follow the rules
    function replay(rec) {
        const p0 = new Position(rec.n);
        for (const v of rec.setup) p0.grid[p0.fromVertex(v)] = BLACK;
        for (const v of rec.white || []) p0.grid[p0.fromVertex(v)] = WHITE;
        p0.toPlay = colorOf(rec.first || (rec.setup.length ? 'W' : 'B'));
        const all = [p0];
        for (const m of rec.moves) {
            const p = all[all.length - 1], c = colorOf(m.c);
            if (p.toPlay !== c) { p.toPlay = c; p.ko = -1; } // the same colour twice in a row: files allow it
            const r = p.play(p.fromVertex(m.v), c);
            if (!r.pos) break;
            all.push(r.pos);
        }
        return all;
    }

    function writeResult(over) {
        if (!over) return '';
        const m = /^(Black|White) wins(?: by ([\d.]+))?/.exec(over.result);
        if (!m) return /draw/i.test(over.result) ? '0' : '';
        return `${m[1][0]}+${m[2] || (/resign/i.test(over.result + (over.detail || '')) ? 'R' : /on time/.test(over.result) ? 'T' : '')}`;
    }

    function write(rec) {
        const p = new Position(rec.n), esc = s => String(s).replace(/[\\\]]/g, '\\$&');
        const pt = v => { const i = p.fromVertex(v); return i < 0 ? '' : String.fromCharCode(97 + i % rec.n, 97 + Math.floor(i / rec.n)); };
        const stones = (id, list) => (list && list.length ? id + list.map(v => `[${pt(v)}]`).join('') : '');
        const re = writeResult(rec.over), tag = (id, v) => (v ? `${id}[${esc(v)}]` : '');
        const white = rec.white || [];
        return `(;GM[1]FF[4]CA[UTF-8]AP[Weiqi]SZ[${rec.n}]KM[${rec.komi}]RU[${{ chinese: 'Chinese', japanese: 'Japanese', korean: 'Korean', aga: 'AGA', 'new-zealand': 'NZ', 'tromp-taylor': 'Tromp-Taylor' }[rec.rules] || 'Chinese'}]`
            + tag('PB', rec.names.B) + tag('PW', rec.names.W) + tag('DT', rec.date) + tag('RE', re)
            + (rec.setup.length > 1 && !white.length ? `HA[${rec.setup.length}]` : '') + stones('AB', rec.setup) + stones('AW', white)
            + (!rec.moves.length ? tag('PL', rec.first) : '')
            + '\n' + rec.moves.map((m, j) => `;${m.c}[${pt(m.v)}]${j % 10 === 9 ? '\n' : ''}`).join('') + ')\n';
    }

    return { decode, read, replay, write, extension: 'sgf' };
})();
