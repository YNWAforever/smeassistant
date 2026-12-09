import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import MerchantAssignment from './page';

const mocks = vi.hoisted(() => ({ user: vi.fn(), query: vi.fn(), tx: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getUser: mocks.user }));
vi.mock('@/lib/db/client', () => ({ getPool: () => ({ query: mocks.query }) }));
vi.mock('@/lib/db/transaction', () => ({ withTransaction: mocks.tx }));
vi.mock('@/lib/repositories/claims', () => ({ claimsRepository: { createWorkspaceWithPendingOwner: mocks.create } }));
const staff = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const merchantEnv = {
  PILOT_MERCHANT_NAME: '測試茶餐廳',
  PILOT_MERCHANT_INDUSTRY: '餐飲',
  PILOT_MERCHANT_DISTRICT: '灣仔區',
  PILOT_MERCHANT_OWNER_EMAIL: 'owner@example.test',
  PILOT_MERCHANT_CONSENT: '店主於 2026-12-10 書面同意',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('PILOT_ASSIGNMENT_USER_IDS', `${staff},${other}`);
  for (const [key, value] of Object.entries(merchantEnv)) vi.stubEnv(key, value);
  mocks.user.mockResolvedValue({ id: staff, verified: true });
  // Render reads the assigned decision, then the authorised staff address.
  mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 }).mockResolvedValueOnce({ rows: [{ email: 'staff@example.test' }], rowCount: 1 });
});
afterEach(() => vi.unstubAllEnvs());

async function formAction() {
  const page = await MerchantAssignment();
  const form = page.props.children.find((child: ReactElement) => child.type === 'form');
  return form.props.action as () => Promise<void>;
}

it('denies another account on both display and submission', async () => {
  const action = await formAction();
  mocks.user.mockResolvedValue({ id: other, verified: true });
  await expect(MerchantAssignment()).rejects.toThrow();
  await expect(action()).rejects.toThrow();
  expect(mocks.tx).not.toHaveBeenCalled();
});

it('disables the page entirely when the merchant definition is incomplete', async () => {
  vi.stubEnv('PILOT_MERCHANT_OWNER_EMAIL', '');
  await expect(MerchantAssignment()).rejects.toThrow();
});

it('creates the configured merchant with a pending owner plus the observing staff member', async () => {
  const action = await formAction();
  const db = {
    query: vi.fn()
      .mockResolvedValueOnce({})                       // advisory lock
      .mockResolvedValueOnce({ rowCount: 0 })          // no previous decision
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ email: 'staff@example.test' }] })
      .mockResolvedValue({}),
  };
  mocks.tx.mockImplementation(fn => fn(db));
  mocks.create.mockResolvedValue({ id: 'workspace', slug: 'test-shop' });
  await expect(action()).rejects.toThrow(/REDIRECT/);
  expect(mocks.create).toHaveBeenCalledWith(
    { businessName: '測試茶餐廳', industry: '餐飲', district: '灣仔區', market: 'hk', ownerEmail: 'owner@example.test' },
    { userId: staff, email: 'staff@example.test' },
    db,
  );
  expect(db.query).toHaveBeenCalledWith(expect.stringContaining('is_internal=false'), ['workspace']);
  expect(db.query).toHaveBeenCalledWith(expect.stringContaining('workspace.assigned'), ['workspace', staff, { owner_email: 'owner@example.test', purpose: 'pilot_merchant_hk', consent: merchantEnv.PILOT_MERCHANT_CONSENT, staff_observer_user_id: staff }, 'pilot:merchant:hk:first:assignment']);
});

it('refuses to create the merchant when the confirming staff has no application account', async () => {
  const action = await formAction();
  const db = {
    query: vi.fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValue({}),
  };
  mocks.tx.mockImplementation(fn => fn(db));
  await expect(action()).rejects.toThrow(/pilot_staff_unavailable/);
  expect(mocks.create).not.toHaveBeenCalled();
});

it('omits the observer when the shop owner is the confirming staff account', async () => {
  // A self-operated shop: the owner row already carries this address, and the
  // unique (workspace_id, lower(email)) index forbids a second row for it.
  vi.stubEnv('PILOT_MERCHANT_OWNER_EMAIL', 'staff@example.test');
  const action = await formAction();
  const db = {
    query: vi.fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ email: 'staff@example.test' }] })
      .mockResolvedValue({}),
  };
  mocks.tx.mockImplementation(fn => fn(db));
  mocks.create.mockResolvedValue({ id: 'workspace', slug: 'test-shop' });
  await expect(action()).rejects.toThrow(/REDIRECT/);
  expect(mocks.create).toHaveBeenCalledWith(
    expect.objectContaining({ ownerEmail: 'staff@example.test' }),
    undefined,
    db,
  );
  const payload = db.query.mock.calls.at(-1)?.[1]?.[2] as Record<string, unknown>;
  expect(payload).not.toHaveProperty('staff_observer_user_id');
});

it('reuses an existing decision on replay', async () => {
  const action = await formAction();
  mocks.tx.mockImplementation(fn => fn({ query: vi.fn().mockResolvedValue({ rowCount: 1 }) }));
  await expect(action()).rejects.toThrow(/REDIRECT/);
  expect(mocks.create).not.toHaveBeenCalled();
});

it('shows the assigned state instead of the form once recorded', async () => {
  mocks.query.mockReset();
  mocks.query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 }).mockResolvedValueOnce({ rows: [{ email: 'staff@example.test' }], rowCount: 1 });
  const page = await MerchantAssignment();
  expect(page.props.children.some((child: ReactElement) => child.type === 'form')).toBe(false);
});
