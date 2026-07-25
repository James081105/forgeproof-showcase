import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'overview',
    component: () => import('@/views/OverviewView.vue'),
    meta: { title: 'Overview', verb: '它写 / 它画 / 它验 / 它修' },
  },
  {
    path: '/status',
    name: 'status',
    component: () => import('@/views/StatusView.vue'),
    meta: { title: 'Status' },
  },
  {
    path: '/log',
    name: 'log',
    component: () => import('@/views/LogView.vue'),
    meta: { title: 'Log' },
  },
  {
    path: '/runs',
    name: 'runs',
    component: () => import('@/views/RunsView.vue'),
    meta: { title: 'Runs' },
  },
  {
    path: '/runs/:id',
    name: 'run-detail',
    component: () => import('@/views/RunDetailView.vue'),
    meta: { title: 'Run' },
    props: true,
  },
  {
    path: '/machine',
    name: 'machine',
    component: () => import('@/views/MachineView.vue'),
    meta: { title: 'State Machine' },
  },
  {
    path: '/gate',
    name: 'gate',
    component: () => import('@/views/GateView.vue'),
    meta: { title: 'Gate-v2' },
  },
  {
    path: '/canary',
    name: 'canary',
    component: () => import('@/views/CanaryView.vue'),
    meta: { title: 'Canary & Preflight' },
  },
  {
    path: '/about',
    name: 'about',
    component: () => import('@/views/AboutView.vue'),
    meta: { title: 'Architecture' },
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
  scrollBehavior(_to, _from, saved) {
    return saved ?? { top: 0 }
  },
})

router.afterEach((to) => {
  const t = (to.meta?.title as string | undefined) ?? 'EvoForge Q4'
  document.title = `${t} · EvoForge Q4`
})

export default router
