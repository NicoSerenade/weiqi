# Weiqi

A quiet Go board for the Mac, with two modes:
- **Alone** (offline): you play against KataGo, which can imitate a human of any rank, from 20 kyu to 9 dan, or play at full strength. No internet needed.
- **With friends** (online): the app opens a room on this Mac and gives two single-use links, one for an opponent and one for a teacher. They play from their browser; KataGo (on this Mac) helps everyone.

## Open it
- Applications → **Weiqi**. To keep it in the Dock: right-click its icon while it's open → Options → Keep in Dock.
- Or press ⌘Space, type "Weiqi", Enter.

## Using it
- Click an intersection to play. Your game is saved; it comes back when you reopen the app.
- **S** (or the small icon top right, or Esc) shows or hides the panel. Hidden, you see only the board.
- **H** hint (KataGo's three favourite moves, 1 is best) · **U** or ⌘Z undo · **T** territory · ⇧⌘P pass · ⌘N new game.
- The opponent's level changes at once, even mid-game. Board size, colour and handicap apply when you start a new game.
- The game ends when both players pass in a row; KataGo counts it with Chinese rules (komi 7.5, or 0.5 with handicap).
- **M** mutes or brings back the music and the bamboo grove · **N** next guqin piece. Volumes are in the panel's Sound section.
- A dashed ring appears only after a real mistake (3 points or more), on the point that was better.

## With friends
1. Panel → **With friends**. Choose board, **I am** (Black, White or Teacher), handicap and clock, then **Open a room**.
2. After 10 to 30 seconds two links appear: **For your opponent** and **For a teacher**, or, if you chose Teacher, **For player 1, Black** and **For player 2, White** (two friends play and you teach from the Mac). "Copy link" and send each one (WhatsApp, email).
3. Each link opens once, in one browser. After that it says "Joined" and nobody else can use it. The person can reload or come back in the same browser.
4. Clocks: byo-yomi, Fischer, Canadian, absolute, or none. The clock starts when both players are in.
5. Only the teacher gets KataGo's help: Hint (full strength, deeper search), best moves, the mistake ring and "Better was…". The players see who's ahead and how good their moves were, never what to play. Undo asks the other player. Pass, resign, and a rematch with colours swapped.
6. The teacher (a guest, or you) can't play real moves. Their clicks place translucent stones with a vermilion edge, in the colour of the player to move; they disappear with the next real move.
7. **Close the room** (or quit the app) and the links stop working for good.

How it works: a small server (`server/server.mjs`, Node) listens only on this Mac (127.0.0.1). A Cloudflare quick tunnel (`cloudflared`, no account) gives it a random temporary https address. Only the board is reachable through it, never your files; the address dies when the room closes.

## What's in this folder
- `app/`: the board itself (HTML, CSS, JavaScript). `view.js` draws the board and stones, `app.js` runs the game, `rules.js` the rules, `engine.js` talks to KataGo.
- `app/online.js`: the "With friends" mode; `app/sound.js`: stones, music and ambience; `app/music/`: 10 guqin pieces; `app/sounds/`: stone clicks and the bamboo grove.
- `server/server.mjs`: the room server (rules, seats, single-use links, clocks).
- `media-src/`: the original downloads of the music, kept for reference.
- `mac/`: the Mac window (`main.swift`) and the icon (`icon.png`, drawn by `icon.html`).
- `STYLE.md`: the look and sound; `CLAUDE.md`: rules for Claude when working here.
- `engine/`: KataGo's settings (`weiqi.cfg`) and its two networks in `models/` (about 190 MB, not in git):
  - `kata1-b18c384nbt-…bin.gz`: KataGo's normal network (comes with Homebrew's KataGo, in `/opt/homebrew/opt/katago/share/katago/`).
  - `b18c384nbt-humanv0.bin.gz`: the human-style network that plays like a player of a given rank, from https://github.com/lightvector/KataGo/releases/tag/v1.15.0
- `build.sh`: builds `Weiqi.app`.

The folder works from anywhere. It is its own private GitHub repository (`NicoSerenade/weiqi`); the networks, the built app and the original recordings stay out of git (`.gitignore`).

## After changing something
```
./build.sh --install
```
This builds `Weiqi.app` and replaces the one in Applications (quit Weiqi first, or the script closes it).

## On a new Mac
1. `gh repo clone NicoSerenade/weiqi`, then `brew install katago node cloudflared` (the app looks for them in `/opt/homebrew/bin`). Node and cloudflared are only needed for "With friends".
2. Xcode or its command line tools (`xcode-select --install`), for `swiftc`.
3. Put both networks in `engine/models/`, then `./build.sh --install`.

## Notes
- Speed: an M4 does about 175 searches per second. KataGo looks 300 times per move on 9×9, 200 on 13×13 and 120 on 19×19; at full strength 800 / 500 / 400. Change `VISITS` in `app/app.js` if you want it faster or deeper.
- "Who's ahead" and the move feedback come from KataGo's full-strength judgement, not from the opponent's level.
- If KataGo stops, the status line says so; press R to start it again.
- KataGo's logs: `~/Library/Application Support/Weiqi/logs`.

## Credits
- Guqin recordings: Charlie Huang, via Wikimedia Commons (CC BY 2.5 / CC BY-SA 2.5 / 3.0). Shown in the app's panel; keep the attribution if the app is ever shared.
- Stone clicks: "Yunzi go stone on shin-kaya board" by billhails2, Freesound 588317 (CC0).
- Bamboo grove: "Birds, wind through bamboo and a little waterstream" by tomasloos, Freesound 843520 (CC0).
- KataGo by David Wu (MIT); networks from katagotraining.org.
