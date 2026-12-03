import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'bun:test';

import { RUN_MODES, readsSource } from '../modules/reputation/cutover/run';

/**
 * What the cutover workflow, its task script and this package must agree on, and
 * where the credential that reads Oxy Trust may appear.
 */

const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const read = (...segments: string[]) => readFileSync(path.join(repoRoot, ...segments), 'utf8');
const workflow = read('.github', 'workflows', 'reputation-cutover.yml');
const script = read('.github', 'scripts', 'reputation-cutover-task.sh');

describe('the cutover workflow', () => {
  it('is only ever dispatched by a person', () => {
    const triggers = /^on:\n((?: {2}.*\n|\n)*)/m.exec(workflow)?.[1] ?? '';
    expect(triggers.match(/^ {2}[a-z_]+:/gm)).toEqual(['  workflow_dispatch:']);
  });

  it('defaults to the mode that writes nothing, and offers exactly the modes the code runs', () => {
    expect(workflow).toMatch(/default: rehearse/);
    const options = /options:\n((?: {10}- .*\n)+)/.exec(workflow)?.[1] ?? '';
    expect(options.trim().split(/\s*\n\s*/)).toEqual(RUN_MODES.map((mode) => `- ${mode}`));
  });

  it('gives the source login to exactly the modes that read Oxy Trust', () => {
    const arm = /case "\$MODE" in\n {2}([a-z |-]+)\) reads_source=true/.exec(script)?.[1] ?? '';
    expect(arm.split(' | ')).toEqual(RUN_MODES.filter(readsSource));
  });

  it('runs the entrypoint the image holds', () => {
    expect(script).toContain('packages/backend/dist/scripts/reputation-cutover.js');
    expect(read('packages', 'backend', 'tsconfig.json')).toMatch(/"scripts\/\*\*\/\*\.ts"/);
  });

  it('never turns the ledger on', () => {
    expect(`${workflow}\n${script}`).not.toContain('reputation-settings');
  });
});

describe('the source credential', () => {
  it('is named nowhere but on the cutover task', () => {
    const workflows = path.join(repoRoot, '.github', 'workflows');
    for (const file of readdirSync(workflows)) {
      expect(readFileSync(path.join(workflows, file), 'utf8')).not.toContain(
        'OXY_SOURCE_DATABASE_URL',
      );
    }
    expect(read('.github', 'scripts', 'deploy-ecs-image.sh')).not.toContain('OXY_SOURCE');
    expect(read('packages', 'backend', 'src', 'config', 'index.ts')).not.toContain('OXY_SOURCE');
  });
});
