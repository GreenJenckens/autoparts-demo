import { listRequestPage } from './requests.js';
import { expect, it } from 'vitest';
import { siteRequests } from '@autopartsdemo/db';
import { getCompany, login, setupCompany, useTestApp } from '../test/helpers.js';

const ctx = useTestApp();
it('найдены все заявки даже с одинаковым временем; следующая страница без дублей', async () => {
  await setupCompany(ctx.app);
  const { id: companyId } = await getCompany(ctx.db);
  const { cookies } = await login(ctx.app);
  const createdAt = new Date('2026-12-19T10:00:00.000Z');
  await ctx.db.insert(siteRequests).values(Array.from({ length: 101 }, (_,i) => ({
    companyId, name: 'Тест', phone: '+70000000001', part: 'Синтетика ' + i, createdAt,
  })));
  const list = async (suffix = '') => {
    const reply = await ctx.app.inject({ method:'GET',url:'/api/v1/requests' + suffix,cookies });
    expect(reply.statusCode).toBe(200);
    return reply.json().items as Array<{ id: string }>;
  };
  const first = await list();
  expect(first).toHaveLength(100);
  const last = await list('?before=' + first[99]!.id);
  expect(last).toHaveLength(1);
  expect(new Set([...first,...last].map(row => row.id)).size).toBe(101);
});

it('search precedes pagination, phone and literal terms work, scoped counts ignore status/cursor', async () => {
  await setupCompany(ctx.app);
  const { id: companyId } = await getCompany(ctx.db);
  const { cookies } = await login(ctx.app);
  const recent = new Date('2026-12-19T12:00:00Z');
  await ctx.db.insert(siteRequests).values(Array.from({length: 110}, () => ({
    companyId, name: 'Тест', phone: '+70000000001', part: 'Колодки', createdAt: recent,
  })));
  const rows = await ctx.db.insert(siteRequests).values(['new','done'].map(status => ({
    companyId, name:'Артём', phone:'+7 (000) 000-00-18', part:'PT415 15%_скидка', status, createdAt:new Date('2026-12-18'),
  }))).returning();
  const list = async (query: Record<string, string>) => {
    const r = await ctx.app.inject({method:'GET',url:'/api/v1/requests?' + new URLSearchParams(query),cookies});
    expect(r.statusCode).toBe(200); return r.json();
  };
  const initial = await list({});
  expect(initial.items).toHaveLength(100);
  expect(initial.items.some((x: {part:string}) => x.part.includes('PT415'))).toBe(false);
  expect(initial.nextCursor).toBe(initial.items[99].id);
  const result = await list({q:'0018',status:'done'});
  expect(result.items.map((x: {id:string}) => x.id)).toEqual([rows.find(row=>row.status==='done')!.id]);
  expect(result.counts).toEqual({all:2,new:1,done:1,in_progress:0,cancelled:0});
  expect(result.nextCursor).toBeNull();
  expect((await list({q:'0018'})).items).toHaveLength(2);
  expect((await list({q:'___'})).items).toHaveLength(0);
  // The schema allows one company per installation. Exercise the other scope
  // without weakening its singleton constraint or manufacturing an authenticated session.
  const other = await listRequestPage(ctx.db, '11111111-1111-4111-8111-111111111111', {
    q:'pt415', before:rows[0]!.id,
  });
  expect(other.items).toEqual([]); expect(other.counts.all).toBe(0); expect(other.nextCursor).toBeNull();
  expect((await list({q:'pt415',companyId:'11111111-1111-4111-8111-111111111111'})).counts.all).toBe(2);
  expect((await list({q:'pt415', before:'11111111-1111-4111-8111-111111111111'})).items).toHaveLength(0);
  expect((await ctx.app.inject({method:'GET',url:'/api/v1/requests?q=PT415'})).statusCode).toBe(401);
});
