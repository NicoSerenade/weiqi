// The rules of Go for the board itself: placing stones, captures, suicide and simple ko.
// KataGo keeps its own copy of the game; this one lets the board answer at once.
'use strict';

const LETTERS = 'ABCDEFGHJKLMNOPQRST'; // GTP skips I

const BLACK = 1, WHITE = -1;
const colorOf = c => (c === 'B' ? BLACK : WHITE);
const letterOf = s => (s === BLACK ? 'B' : 'W');

class Position {
    constructor(n) {
        this.n = n;
        this.grid = new Int8Array(n * n);
        this.toPlay = BLACK;
        this.ko = -1;
        this.caps = { [BLACK]: 0, [WHITE]: 0 }; // stones taken by each colour
    }

    clone() {
        const p = new Position(this.n);
        p.grid.set(this.grid);
        p.toPlay = this.toPlay;
        p.ko = this.ko;
        p.caps = { ...this.caps };
        return p;
    }

    toVertex(i) {
        if (i < 0) return 'pass';
        const x = i % this.n, y = Math.floor(i / this.n);
        return LETTERS[x] + (this.n - y);
    }

    fromVertex(v) {
        if (!v || /^pass$/i.test(v)) return -1;
        const x = LETTERS.indexOf(v[0].toUpperCase());
        const y = this.n - parseInt(v.slice(1), 10);
        if (x < 0 || x >= this.n || !(y >= 0 && y < this.n)) return null;
        return y * this.n + x;
    }

    neighbors(i) {
        const n = this.n, x = i % n, out = [];
        if (x > 0) out.push(i - 1);
        if (x < n - 1) out.push(i + 1);
        if (i >= n) out.push(i - n);
        if (i < n * (n - 1)) out.push(i + n);
        return out;
    }

    group(i) {
        const color = this.grid[i], stones = [i], libs = new Set(), seen = new Set([i]);
        for (let k = 0; k < stones.length; k++) {
            for (const j of this.neighbors(stones[k])) {
                const c = this.grid[j];
                if (c === 0) libs.add(j);
                else if (c === color && !seen.has(j)) { seen.add(j); stones.push(j); }
            }
        }
        return { stones, libs };
    }

    // Returns the new position, or a reason the move is illegal.
    play(i, color = this.toPlay) {
        if (i < 0) {
            const p = this.clone();
            p.toPlay = -color;
            p.ko = -1;
            return { pos: p };
        }
        if (this.grid[i] !== 0) return { error: 'occupied' };
        if (i === this.ko && color === this.toPlay) return { error: 'ko' };

        const p = this.clone();
        p.grid[i] = color;
        let taken = [];
        for (const j of p.neighbors(i)) {
            if (p.grid[j] === -color) {
                const g = p.group(j);
                if (g.libs.size === 0) {
                    for (const s of g.stones) p.grid[s] = 0;
                    taken = taken.concat(g.stones);
                }
            }
        }
        const own = p.group(i);
        if (own.libs.size === 0) return { error: 'suicide' };

        p.caps[color] += taken.length;
        p.ko = (taken.length === 1 && own.stones.length === 1 && own.libs.size === 1) ? taken[0] : -1;
        p.toPlay = -color;
        return { pos: p, taken };
    }
}

function starPoints(n) {
    const lines = n === 19 ? [3, 9, 15] : n === 13 ? [3, 6, 9] : n === 9 ? [2, 4, 6] : [];
    const pts = [];
    for (const y of lines) for (const x of lines) {
        if (n === 9 && (x === 4) !== (y === 4)) continue; // 9x9: four corners and the centre
        pts.push(y * n + x);
    }
    return pts;
}
