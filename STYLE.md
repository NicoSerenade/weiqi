# Weiqi style

The feeling: playing Go outdoors in ancient China, on a warm night, inside an old landscape scroll (*shan shui*, "mountains and water"). It should be quiet, warm and a little poetic, and never a theme park. One or two ancient touches per screen are enough. When in doubt, take one out.

## Colours
The tokens are in `app/style.css` under `:root`.

**The room** (page, panel and controls):

| Use | Colour |
| --- | --- |
| Page: night in pine ink and jade (never black) | `#1d2d2a` |
| Panel | `#16221f` |
| Deepest shade: the board's flat offset shadow, dark buttons | `#0f1a18` |
| Main text and icons: peach | `#e8a77e` |
| Titles and the status line: ivory | `#fbf1e4` |
| Quiet text: old silk | `#b4ab95` |
| Thin dividers | `rgba(232,167,126,.18)` |

**Accents** (use them sparingly):

| Use | Colour |
| --- | --- |
| Terracotta: active controls | `#c9622f` |
| Vermilion: the seal, the teacher's stone edge, the mistake ring | `#a9481a` |
| Coffee | `#8a4f32` |
| Ink: the board's grid and outline | `#2a1f18` |

**The board:**
- Honey kaya wood with soft straight grain, lit a little from the top left.
- Ink grid lines, star points as small ink dots.
- A 2 px ink border and a flat offset shadow in `#0f1a18`. No blur.

**The stones** are Yunzi: matte and rounded, softly lit from the top left, with a faint warm bounce light from the wood.
- Black is deep slate (`#0a0807` to `#4a4239`), never pure black with a bright highlight.
- White is warm porcelain (`#fffcf4` to `#d9c8ab`).
- No dots, rings or rims on the stones, which would make them look like discs.

## Type
- **Lora** for titles, the status line and numbers. Weights 400 to 700.
- **Hanken Grotesk** for everything else.
- Both are bundled in `app/fonts/`. The app works offline, so never load web fonts.
- **Chinese characters** (the seal, music titles) use Songti (`'Songti TC','Songti SC','STSong'`), and only as small accents beside the English, never instead of it.

## Ancient touches (the complete list; don't add more without asking)
- The vermilion seal next to the name in the panel.
- The line under the name, from the time: "A conversation of hands" is 手談 (shǒután), what the monk Zhi Dun called Go in the 4th century, as told in *A New Account of the Tales of the World* (5th century).
- The landscape along the bottom of the window, always just lighter than the page: two ranges of steep mountains that sink into mist, a pale moon, and small in the distance a pagoda, two pines and a fishing boat; in the middle, on a lake, two people playing Go in a pavilion, a bridge and three cranes. The middle appears only on the story page, where no board covers it.
- The last-move mark: a single brush dot (丶). It is ivory on black stones and ink on white ones.
- Teacher stones: translucent stones in the colour of the player to move, with a thin vermilion edge.
- The mistake ring: a dashed vermilion ring that appears only for mistakes of 3 points or more.
- **Sound:** real Yunzi stones on wood, at a modest volume; guqin music; an optional bamboo-grove background (wind, birds, a stream). Nothing synthetic or metallic.

## Going over a game
Nothing new is drawn, only hints: terracotta for the best move, peach for the others (five at most), and an ink ring around the one that was played. The arrows under the board are thin peach lines, like the panel's icon.

## Layout and motion
- The board comes first. The panel slides away completely ("board only"), and then even the status line hides unless it has something to say.
- Use lots of space and few colours, with no gradients in the interface. Gradients belong only to the wood, the stones and the mist.
- Motion is soft and short: a fade, a slide, nothing that bounces.

## App icon
`mac/icon.html` draws the icon in a canvas, and the result is saved as `mac/icon.png`:
- a rounded tile of jade-green lacquer with a soft gloss at the top;
- a round "moon gate" with a bronze-wood rim, opening onto polished kaya with a few grid lines;
- two glossy, smooth stones, one black and one white, touching diagonally;
- a small vermilion seal 弈 (yì, the old name of Go) over the lower right.

Unlike the interface, the icon may shine. It is meant to look like a precious object.

## The story page
`app/about.js`, opened from the panel or the app menu. The page colour, the whole landscape, and above it four short chapters, one for each name the game has had (characters, name, place and date, a few lines). Only facts that can be traced; a legend is told as a legend.
