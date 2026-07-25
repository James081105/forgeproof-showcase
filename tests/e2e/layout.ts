import { expect, type Page } from "@playwright/test";

const siblingGroups = [
  "body",
  ".home-grid",
  ".request-form",
  ".status-strip",
  ".run-layout",
  ".state-track",
  ".timeline",
  ".result-lead",
  ".section-stack",
  ".detail-grid",
  ".comparison-grid",
  ".claims-grid",
  ".metrics-grid",
  ".demo-grid"
];

export interface RuntimeFailures {
  messages: string[];
}

export function collectRuntimeFailures(page: Page): RuntimeFailures {
  const failures: RuntimeFailures = { messages: [] };
  page.on("console", (message) => {
    if (message.type() === "error") failures.messages.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => failures.messages.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => {
    failures.messages.push(`requestfailed: ${request.method()} ${request.url()} ${request.failure()?.errorText ?? ""}`);
  });
  return failures;
}

export async function expectHealthyLayout(page: Page): Promise<void> {
  await expect(page.locator("#app")).toBeVisible();
  await expect.poll(async () => (await page.locator("body").innerText()).trim().length).toBeGreaterThan(80);

  const diagnostics = await page.evaluate((groups) => {
    const visible = (element: Element): element is HTMLElement => {
      if (!(element instanceof HTMLElement)) return false;
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0;
    };
    const overlap = (left: DOMRect, right: DOMRect) =>
      Math.min(left.right, right.right) - Math.max(left.left, right.left) > 1 &&
      Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top) > 1;
    const label = (element: HTMLElement) => {
      const identity = element.id ? `#${element.id}` : element.className ? `.${String(element.className).trim().replaceAll(" ", ".")}` : "";
      return `${element.tagName.toLowerCase()}${identity}`;
    };
    const overlaps: string[] = [];

    for (const selector of groups) {
      for (const parent of document.querySelectorAll(selector)) {
        const children = Array.from(parent.children).filter(visible);
        for (let leftIndex = 0; leftIndex < children.length; leftIndex += 1) {
          for (let rightIndex = leftIndex + 1; rightIndex < children.length; rightIndex += 1) {
            const left = children[leftIndex]!;
            const right = children[rightIndex]!;
            if (overlap(left.getBoundingClientRect(), right.getBoundingClientRect())) {
              overlaps.push(`${selector}: ${label(left)} overlaps ${label(right)}`);
            }
          }
        }
      }
    }

    const controls = Array.from(document.querySelectorAll("a[href], button, input, textarea")).filter(visible);
    for (let leftIndex = 0; leftIndex < controls.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < controls.length; rightIndex += 1) {
        const left = controls[leftIndex]!;
        const right = controls[rightIndex]!;
        if (!left.contains(right) && !right.contains(left) && overlap(left.getBoundingClientRect(), right.getBoundingClientRect())) {
          overlaps.push(`controls: ${label(left)} overlaps ${label(right)}`);
        }
      }
    }

    const unloadedImages = Array.from(document.images)
      .filter((item) => visible(item) && (!item.complete || item.naturalWidth === 0))
      .map((item) => item.currentSrc || item.src);
    const viewportWidth = document.documentElement.clientWidth;
    const overflowingElements = Array.from(document.querySelectorAll("body *"))
      .filter(visible)
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.left < -1 || box.right > viewportWidth + 1)
      .map(({ element, box }) => `${label(element)} [${box.left.toFixed(1)}, ${box.right.toFixed(1)}]`);

    return {
      bodyTextLength: document.body.innerText.trim().length,
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      overflowingElements,
      overlaps,
      unloadedImages
    };
  }, siblingGroups);

  expect(diagnostics.bodyTextLength).toBeGreaterThan(80);
  expect(diagnostics.horizontalOverflow, `horizontal overflow: ${diagnostics.horizontalOverflow}px`).toBeLessThanOrEqual(1);
  expect(diagnostics.overflowingElements, diagnostics.overflowingElements.join("\n")).toEqual([]);
  expect(diagnostics.overlaps, diagnostics.overlaps.join("\n")).toEqual([]);
  expect(diagnostics.unloadedImages, diagnostics.unloadedImages.join("\n")).toEqual([]);

  const alerts = page.locator('[role="alert"]');
  for (let index = 0; index < await alerts.count(); index += 1) {
    await expect(alerts.nth(index)).toBeEmpty();
  }
}

export function expectNoRuntimeFailures(failures: RuntimeFailures): void {
  expect(failures.messages, failures.messages.join("\n")).toEqual([]);
}
