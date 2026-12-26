# Weiqi

A quiet Go board for the Mac, with three modes:
- **Alone** (offline): you play against KataGo, which can imitate a human of any rank, from 20 kyu to 9 dan, or play at full strength. No internet needed.
- **With friends** (online): the app opens a room on this Mac. Each link lets one person in, up to seven people. Inside, everyone chooses to play Black, to play White, or to be a teacher, and can change without leaving. They use their browser; KataGo runs on this Mac.
- **Free board** (offline): an empty board to try things on. You place both colours, and KataGo gives hints for any position.

## Open it
- Applications → **Weiqi**. To keep it in the Dock: right-click its icon while it's open → Options → Keep in Dock.
- Or press ⌘Space, type "Weiqi", Enter.

## Using it
- Click an intersection to play. Your game is saved; it comes back when you reopen the app.
- Panel → **The story of the game**, or the app menu → About Weiqi: where Go comes from, over the whole landscape. Esc goes back.
- **S** (or the small icon top right, or Esc) shows or hides the panel. Hidden, you see only the board.
- **H** hint: every point that matters now, with how many points it gains over not playing there (+10). The darkest is KataGo's first choice; points worth less than 60% of it stay hidden (`HINT_SHARE` in `app/app.js`) · **U** or ⌘Z undo · **T** territory · ⇧⌘P pass · ⌘N new game.
- The opponent's level changes at once, even mid-game. Board size, colour and handicap apply when you start a new game.
- The game ends when both players pass in a row; KataGo counts it with Chinese rules (komi 7.5, or 0.5 with handicap).
- **M** mutes or brings back the music and the bamboo grove · **N** next guqin piece. Volumes are in the panel's Sound section.
- A dashed ring appears only after a real mistake (3 points or more), on the point that was better.

## Free board
1. Panel → **Free board**. Your game against KataGo waits, saved, and continues when you go back to **Alone**.
2. Click an empty point to place a stone, or a stone to take it off. Captures, ko and suicide follow the rules.
3. **Stones**: in turns (**A**), only Black (**B**) or only White (**W**). Hints, at full strength, are for the colour that goes next.
4. **U** undoes any step, even **Clear**. Each board size keeps its own stones, also after quitting the app.
5. "Who's ahead" counts 7.5 komi for White, with Chinese rules.

## Alone, with teachers watching
1. While you play KataGo: panel → **Teacher** → **Invite a teacher**. After 10 to 30 seconds, **Copy a link** and send it. Each click makes a new link, for one more teacher. Your game goes on as it was.
2. Teachers open it in a browser, see every move, undo and new game, and click to place translucent teaching stones with a vermilion edge, which appear on your board. They vanish when a real move is played.
3. Teachers see KataGo's feedback on your moves and can ask for hints; those hints don't show on your board.
4. **Stop sharing**, opening a room with friends, or quitting the app ends the links. The game stays on your Mac.

## With friends
1. Panel → **With friends**. Choose board, handicap and clock, then **Open the room**.
2. After 10 to 30 seconds, **Copy a link** and send it. Click again for each person: every click makes a new link, and each link lets one person in, once. Up to seven people, you included: two players and five teachers.
3. Inside, everyone sets **I am**: Black, White or Teacher, and a name if they like. A seat is free when nobody has it or its player has left. Roles can change at any time, even in the middle of a game: the game and its clock wait until both seats are taken again.
4. A person can reload, or open their link again in the same browser, and keeps their place.
5. Clocks: byo-yomi, Fischer, Canadian, absolute, or none. The clock starts with the first move.
6. Only teachers get KataGo's help: Hint (full strength, deeper search), best moves, the mistake ring and "Better was…". Players, and anyone still choosing, see who's ahead and how good the moves were, never what to play. Undo asks the other player.
7. Teachers can't play real moves. Their clicks place translucent stones with a vermilion edge, in the colour of the player to move; they disappear with the next real move.
8. The host starts the next game, with the same people: **Play again, colours swapped** when a game ends, or **Next game** in the panel, with another board, handicap or clock.
9. **Close the room** (or quit the app) and the links stop working for good.

How it works: a small server (`server/server.mjs`, Node) listens only on this Mac (127.0.0.1). A Cloudflare quick tunnel (`cloudflared`, no account) gives it a random temporary https address. Only the board is reachable through it, never your files; the address dies when the room closes.

## What's in this folder
- `app/`: the board itself (HTML, CSS, JavaScript). `view.js` draws the board and stones, `app.js` runs the game, `rules.js` the rules, `engine.js` talks to KataGo.
- `app/study.js`: the free board; `app/online.js`: the "With friends" mode; `app/sound.js`: stones, music and ambience; `app/music/`: 10 guqin pieces; `app/sounds/`: stone clicks and the bamboo grove.
- `server/server.mjs`: the room server (rules, people and roles, single-use links, clocks).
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
