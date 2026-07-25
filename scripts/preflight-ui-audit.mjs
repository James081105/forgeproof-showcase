import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { chromium } from '@playwright/test'

const root = resolve(import.meta.dirname, '..')
const outputDir = resolve(root, 'docs/assets/preflight-ui-audit')
const baseUrl = process.env.FORGEPROOF_UI_URL ?? 'http://127.0.0.1:5173'
mkdirSync(outputDir, { recursive: true })

const cases = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
]

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const report = []

try {
  for (const auditCase of cases) {
    const context = await browser.newContext({
      viewport: { width: auditCase.width, height: auditCase.height },
      deviceScaleFactor: 1,
    })
    const page = await context.newPage()
    const consoleErrors = []
    const pageErrors = []
    const failedRequests = []
    const errorResponses = []
    let submittedRun = false

    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/runs') {
        submittedRun = true
      }
    })
    page.on('requestfailed', (request) => {
      failedRequests.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText ?? 'failed'}`)
    })
    page.on('response', (response) => {
      if (response.status() >= 400) errorResponses.push(`${response.status()} ${response.url()}`)
    })

    const response = await page.goto(`${baseUrl}/runs`, {
      waitUntil: 'networkidle',
      timeout: 30_000,
    })
    await page.getByRole('heading', { name: '运行记录' }).waitFor()
    await page.locator('tbody .runrow').first().waitFor()

    const titleInput = page.getByLabel('来源标题')
    const briefInput = page.getByLabel('任务说明')
    const durationInput = page.getByLabel('时长（秒）· 可选')
    const submitButton = page.getByRole('button', { name: '启动锻造' })

    const initialDisabled = await submitButton.isDisabled()
    await titleInput.fill('现场盲测预检')
    await briefInput.fill('验证前端输入和多轮启动按钮状态，但本次预检不提交真实运行。')
    await durationInput.fill('3600')
    const enabledAfterValidInput = await submitButton.isEnabled()
    const failedUncommittedCount = await page.getByText('FAILED_UNCOMMITTED', { exact: false }).count()

    const layout = await page.evaluate(() => {
      const root = document.documentElement
      const table = document.querySelector('.rtable')
      const controls = Array.from(document.querySelectorAll('input, textarea, button'))
      const clippedControls = controls
        .map((element) => {
          const rect = element.getBoundingClientRect()
          return {
            tag: element.tagName,
            text: element.getAttribute('placeholder') ?? element.textContent?.trim() ?? '',
            left: rect.left,
            right: rect.right,
            width: rect.width,
          }
        })
        .filter((rect) => rect.left < -0.5 || rect.right > window.innerWidth + 0.5)
      return {
        innerWidth: window.innerWidth,
        scrollWidth: root.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        pageOverflow: root.scrollWidth > window.innerWidth || document.body.scrollWidth > window.innerWidth,
        clippedControls,
        tableScroll: table
          ? {
              clientWidth: table.clientWidth,
              scrollWidth: table.scrollWidth,
              overflowX: getComputedStyle(table).overflowX,
            }
          : null,
        devtoolsOverlayCount: document.querySelectorAll('[data-vue-devtools], vite-plugin-vue-devtools').length,
      }
    })

    const screenshot = resolve(outputDir, `runs-${auditCase.name}-${auditCase.width}x${auditCase.height}.png`)
    await page.screenshot({ path: screenshot, fullPage: true })

    report.push({
      viewport: auditCase,
      httpStatus: response?.status() ?? null,
      url: page.url(),
      initialDisabled,
      enabledAfterValidInput,
      submittedRun,
      failedUncommittedCount,
      layout,
      consoleErrors,
      pageErrors,
      failedRequests,
      errorResponses,
      screenshot,
    })
    await context.close()
  }
} finally {
  await browser.close()
}

const reportPath = resolve(outputDir, 'report.json')
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
console.log(JSON.stringify({ reportPath, report }, null, 2))

const failed = report.some((result) =>
  result.httpStatus !== 200 ||
  !result.initialDisabled ||
  !result.enabledAfterValidInput ||
  result.submittedRun ||
  result.failedUncommittedCount === 0 ||
  result.layout.pageOverflow ||
  result.layout.clippedControls.length > 0 ||
  result.layout.devtoolsOverlayCount > 0 ||
  result.consoleErrors.length > 0 ||
  result.pageErrors.length > 0 ||
  result.failedRequests.length > 0 ||
  result.errorResponses.length > 0,
)

if (failed) process.exitCode = 1
