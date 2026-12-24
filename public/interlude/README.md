# 幕間任務 scene assets

Used by `app/interlude/page.tsx`, styled by `.il-*` in `app/globals.css`.

| File | What | Notes |
|---|---|---|
| `bg-<mission key>.webp` | one background per mission | tiled with its own mirror image, so the two edges do NOT need to match; the floor line must sit 87% down |
| `investigator-walk.webp` | the walker, nine equal frames in one row (3006x440) | 0-7 are two steps, 8 is standing; side view facing RIGHT |

If the frame count changes, update `background-size` and `steps()` on `.il-body`.
The scroll time (`--loop`) and the walk cycle are matched so the feet do not
slide: change one and the other has to change with it.

The previous pixel-art street and character are in git history; its source sheet
is still at `art-source/char-walk-sheet.png` (`scripts/split-walk-sheet.js`).
