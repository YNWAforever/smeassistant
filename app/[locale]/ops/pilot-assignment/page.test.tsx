import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import PilotAssignment from './page';

const mocks = vi.hoisted(() => ({ user: vi.fn(), query: vi.fn(), tx: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getUser: mocks.user }));
vi.mock('@/lib/db/client', () => ({ getPool: () => ({ query: mocks.query }) }));
vi.mock('@/lib/db/transaction', () => ({ withTransaction: mocks.tx }));
vi.mock('@/lib/repositories/claims', () => ({ claimsRepository: { createWorkspaceWithOwner: mocks.create } }));
const staff = '11111111-1111-4111-8111-111111111111';
const owner = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('PILOT_ASSIGNMENT_USER_IDS', `${staff},${owner}`);
  mocks.user.mockResolvedValue({id: staff, verified: true});
  mocks.query.mockResolvedValueOnce({rowCount: 0}).mockResolvedValueOnce({rows: [{email: 'owner@example.test'}]});
});
afterEach(() => vi.unstubAllEnvs());

async function formAction() {
  const page = await PilotAssignment();
  const form = page.props.children.find((child: ReactElement) => child.type === 'form');
  return form.props.action;
}
it('denies another account on both display and submission', async () => {
  const action = await formAction();
  mocks.user.mockResolvedValue({id: owner, verified: true});
  await expect(PilotAssignment()).rejects.toThrow();
  await expect(action()).rejects.toThrow();
  expect(mocks.tx).not.toHaveBeenCalled();
});
it('creates only the configured owner workspace and records the confirming staff identity', async () => {
  const action = await formAction();
  const db = {query: vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({rowCount:0}).mockResolvedValueOnce({rowCount:1, rows:[{email:'owner@example.test'}]}).mockResolvedValue({})};
  mocks.tx.mockImplementation(fn => fn(db));
  mocks.create.mockResolvedValue({id:'workspace'});
  await expect(action()).rejects.toThrow(/REDIRECT/);
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ownerUserId:owner,market:'hk'}),db);
  expect(db.query).toHaveBeenCalledWith(expect.stringContaining('is_internal=true'),['workspace']);
  expect(db.query).toHaveBeenCalledWith(expect.stringContaining('workspace.assigned'),['workspace',staff,{owner_user_id:owner,purpose:'internal_hk_pilot'},'pilot:internal-hk:g0:assignment']);
});
it('reuses an existing decision on replay', async () => {
  const action = await formAction();
  mocks.tx.mockImplementation(fn => fn({query:vi.fn().mockResolvedValue({rowCount:1})}));
  await expect(action()).rejects.toThrow(/REDIRECT/);
  expect(mocks.create).not.toHaveBeenCalled();
});
