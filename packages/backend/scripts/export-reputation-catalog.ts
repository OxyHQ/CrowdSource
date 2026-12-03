import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { catalogJson, catalogMarkdown } from '../src/modules/reputation/catalog/exportCatalog';

/** Writes `docs/reputation/catalog-v5.{md,json}` from the catalog the service prices from. */
const target = path.resolve(__dirname, '../../../docs/reputation');
writeFileSync(path.join(target, 'catalog-v5.md'), catalogMarkdown());
writeFileSync(path.join(target, 'catalog-v5.json'), catalogJson());
console.log(
  'Wrote docs/reputation/catalog-v5.md and catalog-v5.json; run `bun run lint:fix` to format the JSON.',
);
