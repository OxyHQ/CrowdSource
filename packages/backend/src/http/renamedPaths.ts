import type { RequestHandler } from 'express';

/**
 * The paths Reputation was served on before it was renamed Ethos (2026-12-14),
 * each with the path that replaced it.
 *
 * An old path is REWRITTEN to its successor before anything routes it, so there
 * is one handler, one set of guards and one rate limit per operation and the two
 * spellings cannot drift. The response carries `Deprecation` (RFC 9745) and a
 * `successor-version` link (RFC 8288), which is how a caller finds out. The link
 * keeps the query, so following it asks the same question.
 *
 * Matching ignores case because Express routing does.
 */
const RENAMED_PATHS: readonly (readonly [RegExp, string])[] = [
  [/^\/reputation(?=\/|$)/i, '/ethos'],
  [/^\/me\/reputation(?=\/|$)/i, '/me/ethos'],
  [/^\/trust-safety\/reputation(?=\/|$)/i, '/trust-safety/ethos'],
  [/^(\/trust-safety\/applications\/[^/]+)\/reputation-(?=(?:terms|fraud)\/?$)/i, '$1/ethos-'],
];

/** When the old paths became deprecated: 2026-12-14T00:00:00Z, as an RFC 9745 date. */
export const RENAMED_PATHS_DEPRECATION = `@${Date.UTC(2026, 11, 14) / 1000}`;

/** A request target as a `Link` reference: anything that would end it early is encoded. */
const linkTarget = (url: string): string =>
  url.replace(/[^\x21-\x7e]|[<>"]/g, (character) => encodeURIComponent(character));

export const renamedPaths: RequestHandler = (request, response, next) => {
  const renamed = RENAMED_PATHS.find(([pattern]) => pattern.test(request.path));
  if (renamed) {
    const successor = request.path.replace(renamed[0], renamed[1]);
    // `request.url` is the path and query relative to this router: only the path moves.
    request.url = successor + request.url.slice(request.path.length);
    response.set('Deprecation', RENAMED_PATHS_DEPRECATION);
    response.append(
      'Link',
      `<${linkTarget(request.baseUrl + request.url)}>; rel="successor-version"`,
    );
  }
  next();
};
