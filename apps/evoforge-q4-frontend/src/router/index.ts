import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'overview',
    component: () => import('@/views/OverviewView.vue'),
    meta: { title: '概览', verb: '它写 / 它画 / 它验 / 它修' },
  },
  {
    path: '/status',
    name: 'status',
    component: () => import('@/views/StatusView.vue'),
    meta: { title: '状态' },
  },
  {
    path: '/log',
    name: 'log',
    component: () => import('@/views/LogView.vue'),
    meta: { title: '日志' },
  },
  {
    path: '/runs',
    name: 'runs',
    component: () => import('@/views/RunsView.vue'),
    meta: { title: '运行记录' },
  },
  {
    path: '/runs/:id',
    name: 'run-detail',
    component: () => import('@/views/RunDetailView.vue'),
    meta: { title: '运行详情' },
    props: true,
  },
  {
    path: '/runs/:id/gate',
    name: 'run-gate',
    component: () => import('@/views/GateView.vue'),
    meta: { title: '运行门禁' },
    props: true,
  },
  {
    path: '/machine',
    name: 'machine',
    component: () => import('@/views/MachineView.vue'),
    meta: { title: '状态机' },
  },
  {
    path: '/gate',
    name: 'gate',
    component: () => import('@/views/GateView.vue'),
    meta: { title: '门禁-v2' },
  },
  {
    path: '/canary',
    name: 'canary',
    component: () => import('@/views/CanaryView.vue'),
    meta: { title: '金丝雀与预检' },
  },
  {
    path: '/about',
    name: 'about',
    component: () => import('@/views/AboutView.vue'),
    meta: { title: '架构' },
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
  const t = (to.meta?.title as string | undefined) ?? 'ForgeProof 验真进化场'
  document.title = `${t} · ForgeProof 验真进化场`
})

export default router
