import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { clearAllLivePins, enterPinMode, getIframe } from './livemode-helpers';

// A lone Excalidraw scene in preview mode (`crit arch.excalidraw`): the
// canvas page in the preview iframe, comments pinned to the scene's
// elements, and the canvas controls. Fixture: setup-fixtures-preview.sh.

type LiveMessage = { type: string; status?: string };
type PreviewComment = { dom_anchor?: { css_selector?: string; accessible_name?: string } };

function liveMessages(page: Page): Promise<LiveMessage[]> {
  return page.evaluate(() =>
    (window as unknown as { __critLiveMessages?: LiveMessage[] }).__critLiveMessages || []);
}

async function openCanvas(page: Page): Promise<void> {
  await page.goto('/preview');
  await expect(page.locator('#critLiveIframe')).toBeVisible({ timeout: 15_000 });
  await expect.poll(
    async () => (await liveMessages(page)).some((m) => m.type === 'agent-ready'),
    { timeout: 15_000 },
  ).toBe(true);
  await expect(getIframe(page).locator('#crit-canvas-islands')).toBeVisible();
}

// The selector and name each stored pin points at. Preview pins are keyed
// by the iframe's path.
async function pinnedElements(request: APIRequestContext): Promise<(string | undefined)[][]> {
  const resp = await request.get(`/api/file/comments?path=${encodeURIComponent('/preview-content/')}`);
  expect(resp.ok()).toBeTruthy();
  const comments = (await resp.json()) as PreviewComment[];
  return comments.map((c) => [c.dom_anchor?.css_selector, c.dom_anchor?.accessible_name]);
}

async function saveComment(page: Page, body: string): Promise<void> {
  await expect(page.locator('.crit-live-composer')).toBeVisible();
  await page.locator('.crit-live-composer-body').fill(body);
  await page.locator('.crit-live-composer-save').click();
  await expect(page.locator('.crit-live-composer')).toHaveCount(0);
}

test.describe('Excalidraw canvas preview', () => {
  test.beforeEach(async ({ request }) => {
    await clearAllLivePins(request);
  });

  test('a lone scene opens as a canvas, each element an anchor named after it', async ({ page }) => {
    await openCanvas(page);
    const canvas = getIframe(page);
    await expect(canvas.locator('#crit-canvas-error')).toBeHidden();
    // The canvas fills the pane, whatever viewport other previews saved.
    await expect(page.locator('#liveViewportToggle [data-viewport="fit"]')).toHaveClass(/active/);

    await expect(canvas.locator('#excalidraw-auth')).toHaveAttribute('aria-label', 'rectangle "Auth service"');
    await expect(canvas.locator('#excalidraw-db')).toHaveAttribute('aria-label', 'ellipse "Orders DB"');
    await expect(canvas.locator('#excalidraw-query')).toHaveAttribute('aria-label', 'arrow "query"');
    await expect(canvas.locator('#excalidraw-reply'))
      .toHaveAttribute('aria-label', 'arrow from "Orders DB" to "Auth service"');
    await expect(canvas.locator('#excalidraw-note'))
      .toHaveAttribute('aria-label', 'text "Pins name the element they are on"');
    // A shape and its label are one element, as in Excalidraw.
    await expect(canvas.locator('#excalidraw-auth-label')).toHaveCount(0);
  });

  test('an arrow\'s label is drawn on its arrow, not at its saved x and y', async ({ page }) => {
    await openCanvas(page);
    const canvas = getIframe(page);
    // The fixture saves the "query" label at (0, 0), far from its arrow.
    const label = await canvas.locator('#excalidraw-query-label').boundingBox();
    const arrow = await canvas.locator('#excalidraw-query').boundingBox();
    expect(label).not.toBeNull();
    expect(arrow).not.toBeNull();
    expect(label!.x + label!.width / 2).toBeCloseTo(arrow!.x + arrow!.width / 2, 0);
    expect(label!.y + label!.height / 2).toBeCloseTo(arrow!.y + arrow!.height / 2, 0);
  });

  test('a click on a shape in Comment mode pins that element', async ({ page, request }) => {
    await openCanvas(page);
    await enterPinMode(page);
    await getIframe(page).locator('#excalidraw-db').click();
    await saveComment(page, 'Name the table');

    // The id and name point an agent at the element in the scene's JSON.
    await expect.poll(() => pinnedElements(request)).toEqual([['#excalidraw-db', 'ellipse "Orders DB"']]);
    await expect(getIframe(page).locator('.crit-live-marker')).toHaveCount(1);
    const statuses = async () => (await liveMessages(page))
      .filter((m) => m.type === 'pin-resolution-result')
      .map((m) => m.status);
    await expect.poll(statuses).toContain('resolved');
    expect(await statuses()).not.toContain('drifted');
  });

  test('a click on a shape\'s label pins the shape', async ({ page, request }) => {
    await openCanvas(page);
    await enterPinMode(page);
    // The label lets the pointer through, so click where it is drawn.
    const label = await getIframe(page).locator('text', { hasText: 'Auth service' }).boundingBox();
    expect(label).not.toBeNull();
    await page.mouse.click(label!.x + label!.width / 2, label!.y + label!.height / 2);
    await saveComment(page, 'Which auth?');

    await expect.poll(() => pinnedElements(request)).toEqual([['#excalidraw-auth', 'rectangle "Auth service"']]);
  });

  test('the zoom island and keys zoom the drawing, and Fit brings it back', async ({ page }) => {
    await openCanvas(page);
    await enterPinMode(page);
    const canvas = getIframe(page);
    const zoom = canvas.locator('#crit-canvas-zoom');
    const width = async () => (await canvas.locator('#excalidraw-auth').boundingBox())?.width ?? 0;

    // A scene smaller than the pane fits at 100%, never enlarged.
    await expect(zoom).toHaveText('100%');
    await expect.poll(width).toBeCloseTo(200, 0);

    const zoomIn = canvas.getByRole('button', { name: 'Zoom in' });
    await zoomIn.click();
    await expect(zoom).toHaveText('125%');
    await expect.poll(width).toBeCloseTo(250, 0);

    await zoomIn.press('-');
    await expect(zoom).toHaveText('100%');
    await zoomIn.press('+');
    await zoomIn.press('+');
    await expect(zoom).toHaveText('156%');

    await canvas.getByRole('button', { name: 'Zoom to fit' }).click();
    await expect(zoom).toHaveText('100%');
    await expect.poll(width).toBeCloseTo(200, 0);

    // The islands handle their own clicks: none of them became a pin.
    await expect(page.locator('.crit-live-composer')).toHaveCount(0);
  });

  test('the theme island switches the canvas to dark and keeps the view', async ({ page }) => {
    await openCanvas(page);
    const canvas = getIframe(page);
    await expect(canvas.locator('html')).toHaveAttribute('data-canvas-theme', 'light');
    await canvas.getByRole('button', { name: 'Zoom in' }).click();
    await expect(canvas.locator('#crit-canvas-zoom')).toHaveText('125%');

    // The reset button's name follows the zoom it shows.
    await expect(canvas.locator('#crit-canvas-zoom')).toHaveAttribute('aria-label', 'Reset zoom (currently 125%)');

    await canvas.getByRole('button', { name: 'Switch light or dark canvas' }).click();
    await expect(canvas.locator('html')).toHaveAttribute('data-canvas-theme', 'dark');
    await expect(canvas.locator('#crit-canvas-zoom')).toHaveText('125%');

    // Space on a toolbar button presses it rather than starting a pan.
    await canvas.getByRole('button', { name: 'Zoom in' }).press('Space');
    await expect(canvas.locator('#crit-canvas-zoom')).toHaveText('156%');
  });
});

test.describe('Preview on a phone', () => {
  test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });

  async function expectTouchTarget(button: Locator) {
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect.poll(() => button.evaluate(el => {
      const { width, height } = el.getBoundingClientRect();
      return Math.min(width, height);
    })).toBeGreaterThanOrEqual(44);
  }

  async function tapButton(button: Locator) {
    await expectTouchTarget(button);
    await button.tap();
  }

  test.beforeEach(async ({ request }) => {
    await clearAllLivePins(request);
  });

  test('mode and size buttons stay in reach when the header wraps', async ({ page }) => {
    await openCanvas(page);
    for (const mode of ['navigate', 'pin']) {
      const button = page.locator(`#liveModeToggle [data-mode="${mode}"]`);
      await tapButton(button);
      await expect(button).toHaveAttribute('aria-pressed', 'true');
    }

    const frame = page.locator('#critLiveFrame');
    const viewportWidth = page.viewportSize()!.width;
    const sizes = { mobile: 390, tablet: 768, desktop: 1280, fit: viewportWidth - 32 };
    for (const [size, width] of Object.entries(sizes)) {
      const button = page.locator(`#liveViewportToggle [data-viewport="${size}"]`);
      await tapButton(button);
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(frame).toHaveCSS('width', width + 'px');
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewportWidth);
    }
    for (const id of ['commentCount', 'settingsToggle', 'shareBtn', 'finishBtn']) {
      await expectTouchTarget(page.locator('#' + id));
    }

    const height = await frame.evaluate(el => el.clientHeight);
    await tapButton(page.locator('.comments-panel-close'));
    await expect.poll(() => frame.evaluate(el => el.clientHeight)).toBeGreaterThan(height);
  });

  test('comment filters and actions stay tappable after resizing', async ({ page }) => {
    await openCanvas(page);
    await getIframe(page).locator('#excalidraw-db').tap();
    await saveComment(page, 'Name the table');
    const filter = page.locator('#commentsFilterPill [data-filter="open"]');
    await filter.scrollIntoViewIfNeeded();
    await tapButton(filter);
    await expect(filter).toHaveAttribute('aria-checked', 'true');
    const expand = page.locator('#commentsPanelExpandAll');
    await tapButton(expand);
    await expect(expand).toHaveAttribute('aria-pressed', 'true');

    await page.setViewportSize({ width: 901, height: 800 });
    await expect(page.locator('#commentsPanelResizer')).toBeVisible();
    for (const [action, width] of [['edit', 820], ['reply', 360]] as const) {
      await page.setViewportSize({ width, height: 800 });
      const button = page.locator(`button.crit-live-comment-${action}`);
      await button.scrollIntoViewIfNeeded();
      await tapButton(button);
      const input = page.locator(`.crit-live-${action}-textarea`);
      await expect(input).toHaveCSS('font-size', '16px');
      const cancel = page.locator(`.crit-live-${action}-cancel`);
      await cancel.scrollIntoViewIfNeeded();
      await tapButton(cancel);
      await expect(input).toBeHidden();
    }
  });

  test('tapping a shape reopens comments with the form in reach', async ({ page, request }) => {
    await openCanvas(page);
    const panel = page.locator('#commentsPanel');
    await expect(panel).toBeInViewport({ ratio: 1 });
    await tapButton(page.locator('#commentCount'));
    await expect(panel).toBeHidden();
    const canvas = getIframe(page);
    await canvas.locator('#excalidraw-db').tap();
    const input = page.locator('.crit-live-composer-body');
    await expect(input).toHaveCSS('font-size', '16px');
    await input.fill('Name the table');
    const save = page.locator('.crit-live-composer-save');
    await save.scrollIntoViewIfNeeded();
    await tapButton(save);
    await expect.poll(() => pinnedElements(request)).toEqual([['#excalidraw-db', 'ellipse "Orders DB"']]);

    await openCanvas(page);
    await expect(canvas.locator('.crit-live-marker')).toHaveCount(1);
    await canvas.locator('#excalidraw-auth').tap();
    await input.fill('Another\ncomment\non several\nlines');
    await page.setViewportSize({ width: 360, height: 480 });
    const cancel = page.locator('.crit-live-composer-cancel');
    await cancel.scrollIntoViewIfNeeded();
    await tapButton(cancel);
    await expect(input).toBeHidden();
    await expect(page.locator('#commentsPanelCountBadge')).toHaveText('1');
  });
});
