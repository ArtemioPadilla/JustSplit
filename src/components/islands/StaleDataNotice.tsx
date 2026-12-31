/**
 * Inline, non-blocking notice shown above data that rendered from the cache
 * because a refresh failed (B21e, ADR 0015: offline reads keep working from the
 * cache). Plain text, not an alert: the data is usable and OfflineBanner already
 * announces the connectivity change, so this must not interrupt a screen reader.
 */
export default function StaleDataNotice() {
  return (
    <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
      Showing saved data. We couldn't refresh it just now.
    </p>
  );
}
