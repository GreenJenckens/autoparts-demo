import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'
const storageKey = 'autoparts-demo.invalid.v1'
const json = (value:unknown) => new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}})
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })
it('не сбрасывает сохранённый автомобиль до получения задержанного ответа гаража', async () => {
  localStorage.setItem(storageKey,'selected')
  window.history.replaceState(null,'','/')
  let ready!: (r:Response) => void
  const response = new Promise<Response>(resolve => {ready = resolve})
  const fetch = vi.fn(async (url: RequestInfo | URL) => String(url).includes('/auth/me')
    ? json({customer:{id:'buyer',email:'buyer@example.test',firstName:'Тест',lastName:'Тест',phone:'70000000001'}})
    : String(url).includes('/vehicle/garage') ? response : json({items:[]}))
  vi.stubGlobal('fetch',fetch)
  render(<App/>)
  await waitFor(()=>expect(fetch.mock.calls.some(([u])=>String(u).includes('/vehicle/garage'))).toBe(true))
  expect(localStorage.getItem(storageKey)).toBe('selected')
  const vehicle = {kind:'manual',inputLabel:'Тест',label:'Тест',make:'FIXTURE',model:'A',isPrimary:true}
  await act(async ()=> {ready(json({items:[{...vehicle,id:'primary'},{...vehicle,id:'selected',isPrimary:false}]})); await response})
  expect(localStorage.getItem(storageKey)).toBe('selected')
})
