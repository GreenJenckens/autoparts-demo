import { describe, expect, it, vi } from 'vitest';
import type { Database } from '@autopartsdemo/db';
import { addItemFromQuote } from './cart.js';

describe('a zero-stock quote cannot enter a CRM cart', () => {
  it('refuses before any modification or price/stock lookup outside the recorded snapshot', async () => {
    const update = vi.fn(), insert = vi.fn();
    const db = { update, insert, select: () => ({ from: () => ({ innerJoin: () => ({ where: () => ({
      limit: async () => [{ offer: { quantity: 0 }, search: {} }],
    }) }) }) }) } as unknown as Database;
    await expect(addItemFromQuote(db, 'fixture', { id: 'cart' } as Parameters<typeof addItemFromQuote>[2], 'offer', 1))
      .rejects.toThrow('нет подтверждённого остатка');
    expect(update).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });
});
