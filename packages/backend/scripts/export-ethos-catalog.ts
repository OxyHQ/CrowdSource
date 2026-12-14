import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { CATALOGS } from '../src/modules/ethos/catalog';
import { catalogJson, catalogMarkdown } from '../src/modules/ethos/catalog/exportCatalog';

/**
 * Writes `docs/ethos/catalog-v<n>.{md,json}` for every generic catalog, from the
 * files the service loads. A retired one is kept as the archive of what was announced.
 */
const target = path.resolve(__dirname, '../../../docs/ethos');
for (const catalog of CATALOGS.filter((candidate) => candidate.formula === 'generic')) {
  writeFileSync(path.join(target, `catalog-v${catalog.version}.md`), catalogMarkdown(catalog));
  writeFileSync(path.join(target, `catalog-v${catalog.version}.json`), catalogJson(catalog));
}
console.log('Wrote the generic catalogs; run `bun run lint:fix` to format the JSON.');
