import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'bun:test';

/**
 * Reputation must never influence aid, in either direction. This is a legal
 * limit, so it is pinned structurally: no code an aid review can reach imports
 * anything of the reputation ledger, and nothing of the ledger imports aid.
 */
const source = path.resolve(__dirname, '..');

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : filesUnder(full);
    return full.endsWith('.ts') ? [full] : [];
  });
}

function importsOf(file: string): string[] {
  // A type-only import is erased: it connects no behaviour.
  const text = readFileSync(file, 'utf8').replace(/^(import|export) type [^;]*;/gm, '');
  return [...text.matchAll(/(?:from\s+|import\(\s*)'(\.{1,2}\/[^']+)'/g)].flatMap((match) => {
    const base = path.resolve(path.dirname(file), match[1] as string);
    const found = [`${base}.ts`, path.join(base, 'index.ts')].find((candidate) =>
      existsSync(candidate),
    );
    return found ? [found] : [];
  });
}

const relative = (file: string) => path.relative(source, file);

/** The table barrels list every table of the service; they connect no behaviour. */
const BARRELS = new Set(['db/postgres/schema/index.ts', 'db/postgres/tableRegistry.ts']);

/** Everything reachable from `roots`, with the path that reached each file. */
function closure(roots: string[]): Map<string, string[]> {
  const reached = new Map<string, string[]>(roots.map((root) => [root, [relative(root)]]));
  const queue = [...roots];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (BARRELS.has(relative(file))) continue;
    for (const next of importsOf(file)) {
      if (reached.has(next)) continue;
      reached.set(next, [...(reached.get(file) as string[]), relative(next)]);
      queue.push(next);
    }
  }
  return reached;
}

const isReputation = (file: string) =>
  /(^|\/)(modules\/)?reputation|Reputation|\/reputation/.test(file);

const aidFiles = [
  ...filesUnder(path.join(source, 'modules', 'aid')),
  path.join(source, 'db', 'postgres', 'repositories', 'aidJury.ts'),
  path.join(source, 'db', 'postgres', 'repositories', 'scoped', 'aid.ts'),
  path.join(source, 'db', 'postgres', 'schema', 'aid.ts'),
];

describe('aid and reputation never meet', () => {
  it('reaches no reputation code from anything an aid review runs', () => {
    expect(aidFiles.length).toBeGreaterThan(8);
    const reached = closure(aidFiles);
    // A floor: a traversal that followed nothing would prove nothing.
    expect(reached.size).toBeGreaterThan(30);
    const offending = [...reached]
      .filter(([file]) => !BARRELS.has(relative(file)) && isReputation(relative(file)))
      .map(([, via]) => via.join(' -> '));
    expect(offending).toEqual([]);
  });

  it('names nothing of reputation in the aid sources', () => {
    for (const file of aidFiles) {
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
      expect(code, relative(file)).not.toMatch(/reputation|trustTier|karma|ledger/i);
    }
  });

  it('is not imported by the ledger either', () => {
    const ledger = filesUnder(source).filter(
      (file) => !BARRELS.has(relative(file)) && isReputation(relative(file)),
    );
    expect(ledger.length).toBeGreaterThan(10);
    for (const file of ledger) {
      expect(readFileSync(file, 'utf8'), relative(file)).not.toMatch(
        /\/aid\/|\/aid'|aidJury|schema\/aid/,
      );
    }
  });
});
