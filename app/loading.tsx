/** Shown the moment a link is pressed, while the next page is on its way. */
export default function Loading() {
  return (
    <div role="status" className="grid min-h-[60vh] place-items-center">
      <p className="animate-pulse font-serif text-lg text-gold">載入中…</p>
    </div>
  );
}
