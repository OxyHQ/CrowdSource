import { afterAll, describe, expect, it, mock } from 'bun:test';

/** How this service reads `GET /civic/service/eligibility` (oxy ADR 0070). */
const actualCore = await import('@oxy.so/core');
let answer: () => unknown = () => ({});
mock.module('../modules/identity/oxyService', () => ({
  oxyServiceServer: () => ({ civic: { eligibility: async () => answer() } }),
}));

const { readJurorIdentity } = await import('../modules/identity/jurorIdentity');

const refusal = (status: number) => () => {
  throw new actualCore.OxyApiError('refused', { status, code: 'X' });
};

afterAll(() => {
  mock.restore();
});

describe('the Oxy answer about a juror', () => {
  it('passes personhood and the band through', async () => {
    answer = () => ({ accountId: 'u1', isRealPerson: true, ageBand: 'adult' });
    expect(await readJurorIdentity('u1')).toEqual({ realPerson: true, ageBand: 'adult' });
  });

  it('reads no band as unknown, never as an adult', async () => {
    answer = () => ({ accountId: 'u1', isRealPerson: true });
    expect(await readJurorIdentity('u1')).toEqual({ realPerson: true, ageBand: null });
  });

  it('reads a 403 as not eligible', async () => {
    answer = refusal(403);
    expect(await readJurorIdentity('u1')).toEqual({ realPerson: false, ageBand: null });
  });

  it.each([
    ['an outage', refusal(500)],
    ['a route Oxy does not serve', refusal(404)],
    ['an answer about somebody else', () => ({ accountId: 'u2', isRealPerson: true, ageBand: 'adult' })],
    ['a malformed answer', () => ({ accountId: 'u1', isRealPerson: 'yes' })],
  ])('treats %s as unknown, with a 503', async (_label, response) => {
    answer = response;
    await expect(readJurorIdentity('u1')).rejects.toMatchObject({ status: 503 });
  });
});
