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
