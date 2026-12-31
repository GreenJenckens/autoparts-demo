import { lazyPage } from '../lib/lazy-page'

/** The public login does not need the shift dashboard or its data/visualisation modules. */
export const DashboardPage = lazyPage(() => import('../features/overview/ShiftScreen'), 'ShiftScreen')
