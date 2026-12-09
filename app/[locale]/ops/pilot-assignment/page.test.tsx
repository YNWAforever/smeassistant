import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PilotAssignment from './page';

const mocks = vi.hoisted(() => ({ user: vi.fn(), query: vi.fn(), tx: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getUser: mocks.user }));
vi.mock('@/lib/db/client', () => ({ getPool: () => ({ query: mocks.query }) }));
vi.mock('@/lib/db/transaction', () => ({ withTransaction: mocks.tx }));
vi.mock('@/lib/repositories/claims', () => ({ claimsRepository: { createWorkspaceWithOwner: mocks.create } }));
const staff = '11111111-1111-4111-8111-111111111111';
const owner = '22222222-2222-4222-8222-222222222222';
const primaryKey = 'pilot:internal-hk:g0:assignment';
const secondKey = 'pilot:internal-hk:g0:assignment:2';

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('PILOT_ASSIGNMENT_USER_IDS', `${staff},${owner}`);
  mocks.user.mockResolvedValue({ id: staff, verified: true });
  mocks.query
    .mockResolvedValueOnce({ rows: [], rowCount: 0 })
    .mockResolvedValueOnce({ rows: [{ email: 'owner@example.test' }] });
});
afterEach(() => vi.unstubAllEnvs());

/** The page renders one bound action per closed variant; collect them by hidden input value. */
async function actions() {
  const page = await PilotAssignment();
  const found = new Map<string, (formData: FormData) => Promise<void>>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    for (const child of Array.isArray(node) ? node : [node]) {
      if (!child || typeof child !== 'object') continue;
      const element = child as { type?: unknown; props?: { children?: unknown; action?: unknown } };
      if (element.type === 'form') {
        const fields = element.props?.children as Array<{ props?: { name?: string; value?: string } }> | undefined;
        const hidden = (Array.isArray(fields) ? fields : [fields]).find(field => field?.props?.name === 'variant');
        const variant = hidden?.props?.value;
        if (variant) found.set(variant, element.props?.action as (formData: FormData) => Promise<void>);
        continue;
      }
      walk(element.props?.children);
    }
  };
  walk(page.props.children);
  return found;
}

function submission(variant: string) {
  const formData = new FormData();
  formData.set('variant', variant);
  return formData;
}

it('denies another account on both display and submission', async () => {
  const bound = await actions();
  mocks.user.mockResolvedValue({ id: owner, verified: true });
  await expect(PilotAssignment()).rejects.toThrow();
  await expect(bound.get('primary')!(submission('primary'))).rejects.toThrow();
  expect(mocks.tx).not.toHaveBeenCalled();
});

it.each([
  ['primary', primaryKey, 'Kinnso HK Internal Pilot'],
  ['second', secondKey, 'Kinnso HK Internal Pilot 2'],
])('creates only the configured owner workspace for variant %s', async (variant, key, name) => {
  const bound = await actions();
  const db = { query: vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rowCount: 1, rows: [{ email: 'owner@example.test' }] }).mockResolvedValue({}) };
  mocks.tx.mockImplementation(fn => fn(db));
  mocks.create.mockResolvedValue({ id: 'workspace' });
  await expect(bound.get(variant)!(submission(variant))).rejects.toThrow(/REDIRECT/);
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ ownerUserId: owner, ownerEmail: 'owner@example.test', businessName: name, market: 'hk' }), db);
  expect(db.query).toHaveBeenCalledWith(expect.stringContaining('is_internal=true'), ['workspace']);
  expect(db.query).toHaveBeenCalledWith(expect.stringContaining('workspace.assigned'), ['workspace', staff, { owner_user_id: owner, purpose: 'internal_hk_pilot' }, key]);
});

it('rejects a variant outside the closed set', async () => {
  const bound = await actions();
  expect(bound.has('third')).toBe(false);
  const action = bound.get('primary')!;
  await expect(action(submission('third'))).rejects.toThrow();
  expect(mocks.tx).not.toHaveBeenCalled();
});

it('reuses an existing decision on replay', async () => {
  const bound = await actions();
  mocks.tx.mockImplementation(fn => fn({ query: vi.fn().mockResolvedValue({ rowCount: 1 }) }));
  await expect(bound.get('second')!(submission('second'))).rejects.toThrow(/REDIRECT/);
  expect(mocks.create).not.toHaveBeenCalled();
});

it('hides the form of an already assigned variant', async () => {
  mocks.query.mockReset();
  mocks.query
    .mockResolvedValueOnce({ rows: [{ idempotency_key: primaryKey }] })
    .mockResolvedValueOnce({ rows: [{ email: 'owner@example.test' }] });
  const bound = await actions();
  expect([...bound.keys()]).toEqual(['second']);
});
