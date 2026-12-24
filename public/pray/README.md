# 舊神祈願 altar art

`altar.webp` (1576×998, original in `art-source/pray/`) is the picture behind /pray and its full-screen ritual.
The lights are placed in % of this picture (eye 51.6% 31%, burner mouth 53% 51%),
so a replacement needs the same composition, or new numbers in the `.pray-*`
rules of `app/globals.css`. Its edges must stay black: the sides fade out.

# items/

One 512×512 cut-out per 祭品, named by its id in `lib/game/items.ts`. They were
painted by GPT to match the altar: one object, warm candlelight from the lower
left, on plain near-black, then cut out and compressed to WebP with transparency.
An item without a file shows a plain package.
