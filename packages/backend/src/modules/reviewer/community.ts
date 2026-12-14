/**
 * The community a juror's Oxy account speaks for: its primary locale.
 *
 * Oxy's account carries the person's languages as locales, primary first
 * (`es-ES`, `es-AR`, `pt-BR`). A panel limits how many seats one locale takes
 * (`sortition/panelSpec.ts`), so that one community alone cannot supply the
 * votes that decide a case.
 *
 * This is the locale the person chose for their account, and nothing more: not
 * residency, nationality or location, none of which this service holds or
 * infers. It is never shown to anybody, never weighs a vote and never changes
 * who is eligible. An account with no usable locale belongs to no community and
 * is never held back by the limit.
 */
export function communityOf(languages: unknown): string | null {
  const primary: unknown = Array.isArray(languages) ? languages[0] : undefined;
  if (typeof primary !== 'string') return null;
  try {
    const locale = new Intl.Locale(primary);
    return locale.region ? `${locale.language}-${locale.region}` : locale.language;
  } catch {
    return null;
  }
}

/**
 * The country of a community: the region of the account's primary locale, upper
 * case (`es-AR` -> `AR`), or null when the locale names no region (`es`).
 *
 * The same signal `communityOf` reads and nothing new: no location, no
 * residency, no IP, no document. A person whose Oxy language is `en-US` and who
 * lives elsewhere counts as `US` here; the country cap is a diversity heuristic
 * on the locales jurors chose, not a statement about where anybody is. A null
 * country belongs to no country and is never held back by the cap.
 */
export function countryOf(community: string | null | undefined): string | null {
  if (typeof community !== 'string') return null;
  try {
    return new Intl.Locale(community).region?.toUpperCase() ?? null;
  } catch {
    return null;
  }
}
