# Weiqi

Nicolás's private Go app for his Mac. It is a WKWebView app, built with `./build.sh` (`--install` copies it to /Applications). It plays KataGo offline, it has a free board for trying things out, and it can invite other people to the game (friends, teachers, or his own iPad), serving the board through a temporary Cloudflare quick tunnel. `README.md` explains how to use it and how it is built. `STYLE.md` describes the look and the sound: follow it for every visual or sound change.

## Rules
- **Public code.** The GitHub repo is public since 25 December 2026, by his decision. Never commit personal data, keys or anything private: the whole history is visible. Code is GPL-3.0; the music and sounds keep their own licences.
- **Only on GitHub.** Don't host the app or the board on a website or put it in a store without asking him.
- **Never touch the saved game while testing.** The real game lives in the app's WebKit localStorage (key `weiqi.game`, bundle id `com.nicoserenade.weiqi`). The free board is saved next to it, in `weiqi.study`; the two must never mix.
  - Test only with `--snapshot`, which uses non-persistent storage.
  - Or use a separate browser profile.
  - Never run test moves in the installed app.
- **Bundle id.** Keep `com.nicoserenade.weiqi`. Changing it would lose the saved game and settings.
- **KataGo's networks are not in git.** They are about 95 MB each. `README.md` says where to get them.
- **In a room,** KataGo's suggestions go to the teachers and to whoever plays against KataGo. Between two people, no player gets them until the game is over; then anyone can go over it with KataGo (`review-ask`). `test/room.test.mjs` checks this; run `node --test test/*.test.mjs` after touching the server.
- **Hints always use KataGo at full strength,** whatever level the opponent is set to.
- **No choosing for him.** Find, download and set up media yourself, and don't ask him to choose between sounds. Skip anything that needs him to do something by hand.
- **Keep the credits.** The guqin recordings (Charlie Huang, CC BY / BY-SA) must stay credited in the app's panel and in `README.md`. The stones and the bamboo grove are CC0, and KataGo is MIT.
- **Commits.** Technical fixes can be made, committed and pushed without asking. Ask before changing the look or the feel.
- **Language.** Reply in Spanish, using "tú", when he writes in Spanish.
