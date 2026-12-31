import { describe, expect, it } from 'vitest';
import { createSupplierOrderSchema, preflightQuerySchema, sendMegarosDraftSchema } from './supplier-orders.js';
const scope='a'.repeat(64);
const checkout={contactName:'',contactPhone:'',shipmentOfficeId:'42',shipmentDate:'2030-12-25',accountScope:scope};
describe('Megaros order request boundary',()=>{
  it('accepts account-bound options, no customer contact',()=>expect(createSupplierOrderSchema.safeParse({supplierId:'megaros',params:checkout}).success).toBe(true));
  it('rejects customer contacts for Megaros',()=>expect(createSupplierOrderSchema.safeParse({supplierId:'megaros',params:{...checkout, contactPhone:'+70000000001'}}).success).toBe(false));
  it('does not relax prior contact requirements for another supplier',()=>expect(createSupplierOrderSchema.safeParse({supplierId:'rossko',params:{contactName:'',contactPhone:''}}).success).toBe(false));
  it('forbids new override keys for other suppliers',()=>expect(createSupplierOrderSchema.safeParse({supplierId:'rossko',params:{...checkout, contactName:'Fixture', contactPhone:'00000'}}).success).toBe(false));
  it('allows explicit pickup option 0 only under Megaros preflight',()=>{
    expect(preflightQuerySchema.safeParse({supplierId:'megaros',addressId:'0'}).success).toBe(true);
    expect(preflightQuerySchema.safeParse({supplierId:'rossko',addressId:'0'}).success).toBe(false);
  });
  it('validates same-draft selected terms and bound order items',()=>{
    const items=[{orderItemId:'11111111-1111-4111-8111-111111111111',qty:8}];
    expect(sendMegarosDraftSchema.safeParse({items, params:checkout}).success).toBe(true);
    expect(sendMegarosDraftSchema.safeParse({items:[], params:checkout}).success).toBe(false);
    expect(sendMegarosDraftSchema.safeParse({items, params:{...checkout, accountScope: 'unbound'}}).success).toBe(false);
  });
});

it('никогда не принимает пользовательское разрешение цены или локальную идентичность строки',()=>{
 const items=[{orderItemId:'11111111-1111-4111-8111-111111111111',qty:8}];
 for(const k of ['megarosLocalLine','once','priceGuard','one_time_risk_accepted','protectedRoute']){
  const wrong={[k]:{approved:true}};
  expect(preflightQuerySchema.safeParse({supplierId:'megaros',...wrong}).success).toBe(false);
  expect(createSupplierOrderSchema.safeParse({supplierId:'megaros',items,params:{...checkout,...wrong}}).success).toBe(false);
  expect(sendMegarosDraftSchema.safeParse({items,params:{...checkout,...wrong}}).success).toBe(false);
 }
});
