# Weiqi

A quiet Go board for the Mac, with two modes:
- **Game**: you play against KataGo, which can imitate a human of any rank, from 20 kyu to 9 dan, or play at full strength. No internet needed. **Invite** opens that same game to other people, or to your own iPad: one link lets everyone in, up to seven people. Inside, everyone chooses to play Black, to play White, or to be a teacher, and KataGo can keep a seat or give it up. They use their browser; KataGo runs on this Mac.
- **Free board** (offline): an empty board to try things on. You place both colours, and KataGo gives hints for any position.

![Weiqi](docs/screenshot.jpg)

## Install
You need a Mac with macOS 13 or later and [Homebrew](https://brew.sh). Only tried on Apple silicon. There is no ready-made download: your Mac builds the app, which takes a few minutes the first time.
```
xcode-select --install            # Apple's tools; skip it if you have them
brew install katago node cloudflared
git clone https://github.com/NicoSerenade/weiqi.git
cd weiqi
engine/get-networks.sh          # KataGo's two networks, about 190 MB
./build.sh --install
```
The last line puts **Weiqi** in your Applications. `node` and `cloudflared` are only needed to invite other people.

## Open it
- Applications → **Weiqi**. To keep it in the Dock: right-click its icon while it's open → Options → Keep in Dock.
- Or press ⌘Space, type "Weiqi", Enter.

## Using it
- Click an intersection to play. Your game is saved; it comes back when you reopen the app.
- Panel → **The story of the game**, or the app menu → About Weiqi: where Go comes from, over the whole landscape. Esc goes back.
- **S** (or the small icon top right, or Esc) shows or hides the panel. Hidden, you see only the board.
- **H** hint: every point that matters now, with how many points it gains over not playing there (+10). The darkest is KataGo's first choice; points worth less than 60% of it stay hidden (`HINT_SHARE` in `app/app.js`) · **U** or ⌘Z undo · **T** territory · **P** pass · ⌘N new game.
- The opponent's level changes at once, even mid-game. Board size, colour and handicap apply when you start a new game.
- The game ends when both players pass in a row; KataGo counts it with Chinese rules (komi 7.5, or 0.5 with handicap).
- **M** mutes or brings back the music and the bamboo grove · **N** next guqin piece. Volumes are in the panel's Sound section.
- A dashed ring appears only after a real mistake (3 points or more), on the point that was better.

## Free board
1. Panel → **Free board**. Your game against KataGo waits, saved, and continues when you go back to **Game**.
2. Click an empty point to place a stone, or a stone to take it off. Captures, ko and suicide follow the rules.
3. **Stones**: in turns (**A**), only Black (**B**) or only White (**W**). Hints, at full strength, are for the colour that goes next.
4. **U** undoes any step, even **Clear**. Each board size keeps its own stones, also after quitting the app.
5. "Who's ahead" counts 7.5 komi for White, with Chinese rules.

## Going over a game
1. When a game ends, press **Go over the game** (it's also in the panel). It works alone, in a room, and for each guest in their own browser. It opens on the last move.
2. Move with the arrows under the board, **←** and **→**, your mouse's back and forward buttons, or ⌘[ and ⌘]. **↑** jumps to the next mistake, by either player, and **↓** to the one before. The buttons at both ends go to the start and to the end.
3. At each stop, the board shows the best moves for whoever plays next, and the one that was really played has a dark ring. The numbers are the same as in a hint: the points a move gains over not playing there. The panel says what the played move cost. **H** hides the best moves, if you want to think first.
4. **Mistakes** lists the moves of both players that cost the most; click one to go there. KataGo reads the whole game in the background, starting with what's on the screen.
5. **A game from a file:** panel → **Open a file** (⌘O), or drop it on the window. The format is SGF, which OGS, KGS, Fox and the others let you download. The game you were playing waits, untouched.
6. **Save as a file** writes the game as SGF, to open it anywhere else.

## Inviting: friends, teachers, or your iPad
1. In **Game**, press **Invite** (it needs the internet). Your game goes on, with KataGo in its seat. After 10 to 30 seconds (some days Cloudflare needs several minutes; keep the room open), **Copy the link** and send it to everyone: the same link works for the whole room, up to seven people, you included. It stays open until you close the room, so anyone who has it can come in while there's a place.
2. Inside, everyone sets **I am**: Black, White, or Teacher, and a name if they like. Roles can change at any time, even in the middle of a game: the game and its clock wait until both seats are taken. A seat is free when nobody has it or its player has left. Choosing KataGo's seat takes its place.
3. The host chooses what **KataGo plays**: Black, White or nothing, and its level.
4. **To play from the iPad:** set yourself as Teacher on the Mac, open the link on the iPad and choose the free colour. The Mac has to stay on with the lid open; while a room is open it doesn't fall asleep by itself.
5. **Who gets KataGo's help:** teachers always (hints, best moves, the mistake ring and "Better was…"). A player gets it too when playing against KataGo, as when alone. Between two people, the players see who's ahead and how good the moves were, never what to play. Once the game is over, anyone can go over it with KataGo's help.
6. Teachers can't play real moves. Their clicks place translucent stones with a vermilion edge, in the colour of the player to move; they disappear with the next real move.
7. Undo asks the other player; KataGo always agrees.
8. The host starts the next game, with the same people: **Play again, colours swapped** when a game ends, or **Next game** in the panel, with another board, handicap or clock. Clocks: byo-yomi, Fischer, Canadian, absolute, or none. They start with the first move.
9. A person can reload, or open the link again in the same browser, and keeps their place.
10. **Close the room** (or quit the app) and the link stops working for good. The game against KataGo stays on your Mac, with every move played in the room. A game between two people is not saved, and never replaces an unfinished one against KataGo.

How it works: a small server (`server/server.mjs`, Node) listens only on this Mac (127.0.0.1). A Cloudflare quick tunnel (`cloudflared`, no account) gives it a random temporary https address. Only the board is reachable through it, never your files; the address dies when the room closes.

## What's in this folder
- `app/`: the board itself (HTML, CSS, JavaScript). `view.js` draws the board and stones, `app.js` runs the game, `rules.js` the rules, `engine.js` talks to KataGo.
- `app/review.js`: going over a game; `app/record.js`: SGF files; `app/study.js`: the free board; `app/online.js`: the room; `app/sound.js`: stones, music and ambience; `app/music/`: 10 guqin pieces; `app/sounds/`: stone clicks and the bamboo grove.
- `server/server.mjs`: the room server (rules, people and roles, one link for all, clocks).
- `test/`: tests of the room server and of the SGF files.
- `media-src/music/sources.md`: where the music and the sounds came from.
- `mac/`: the Mac window (`main.swift`) and the icon (`icon.png`, drawn by `icon.html`).
- `STYLE.md`: the look and sound; `CLAUDE.md`: rules for Claude when working here.
- `engine/`: KataGo's settings (`weiqi.cfg`) and its two networks in `models/` (about 190 MB, not in git; `engine/get-networks.sh` puts them there):
  - `kata1-b18c384nbt-…bin.gz`: KataGo's normal network (comes with Homebrew's KataGo, in `/opt/homebrew/opt/katago/share/katago/`).
  - `b18c384nbt-humanv0.bin.gz`: the human-style network that plays like a player of a given rank, from https://github.com/lightvector/KataGo/releases/tag/v1.15.0
- `build.sh`: builds `Weiqi.app`.

The folder works from anywhere. The networks, the built app and the original recordings stay out of git (`.gitignore`). Its sibling is [Chaturanga](https://github.com/NicoSerenade/chaturanga), a chess board from ancient India.

## After changing something
```
node --test test/*.test.mjs
./build.sh --install
```
This builds `Weiqi.app` and replaces the one in Applications (quit Weiqi first, or the script closes it).

## Notes
- Speed: an M4 does about 175 searches per second. KataGo looks 300 times per move on 9×9, 200 on 13×13 and 120 on 19×19; at full strength 800 / 500 / 400. Change `VISITS` in `app/app.js` if you want it faster or deeper.
- "Who's ahead" and the move feedback come from KataGo's full-strength judgement, not from the opponent's level.
- If KataGo stops, the status line says so; press R to start it again.
- KataGo's logs: `~/Library/Application Support/Weiqi/logs`.

## Credits
- Guqin recordings: Charlie Huang, via Wikimedia Commons (CC BY 2.5 / CC BY-SA 2.5 / 3.0). Shown in the app's panel; each piece and its licence is in [sources.md](media-src/music/sources.md).
- Stone clicks: "Yunzi go stone on shin-kaya board" by billhails2, Freesound 588317 (CC0).
- Bamboo grove: "Birds, wind through bamboo and a little waterstream" by tomasloos, Freesound 843520 (CC0).
- KataGo by David Wu (MIT); networks from katagotraining.org.

## Licence
The code, the drawings and the icon are free software under the [GNU GPL, version 3](LICENSE): use, study, change and share them, and keep what you share under the same licence. Not covered by it, and under their own licences:
- **Music and sounds:** CC BY, CC BY-SA and CC0; see [sources.md](media-src/music/sources.md).
- **KataGo and its networks:** not included here; you install them yourself (KataGo is MIT).
- **Fonts:** Lora and Hanken Grotesk, under the [SIL Open Font License](app/fonts/).
