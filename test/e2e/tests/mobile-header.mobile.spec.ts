import { test, expect, type Locator, type Page } from '@playwright/test';
import { addComment, clearAllComments, goSection, loadPage } from './helpers';

// The header is sticky, so it cannot be scrolled sideways: a control past the
// right edge of a phone screen is out of reach.

/** Visible elements under `scope` whose box leaves the viewport sideways. */
function offscreen(page: Page, scope: string): Promise<string[]> {
  return page.evaluate((sel) => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const el of document.querySelectorAll(sel + ' *')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < -0.5 || r.right > width + 0.5) out.push(el.id || el.getAttribute('class') || el.tagName);
    }
    return out;
  }, scope);
}

function rect(locator: Locator) {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height };
  });
}

test.describe('Header on a phone', () => {
  test.beforeEach(async ({ request }) => {
    await clearAllComments(request);
  });

  test('every header control stays on screen once comments add the nav buttons', async ({ page, request }) => {
    await addComment(request, 'server.go', 5, 'A comment, so the header shows the comment nav');
    await loadPage(page);
    await expect(page.locator('#commentNavGroup')).toBeVisible();

    await expect.poll(() => offscreen(page, '.header')).toEqual([]);
    const scroll = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(scroll.scroll).toBeLessThanOrEqual(scroll.client);

    // The actions sit beside the left block: to its right, sharing its rows.
    const left = await rect(page.locator('.header-left'));
    const right = await rect(page.locator('.header-right'));
    expect(right.left).toBeGreaterThanOrEqual(left.right);
    expect(right.top).toBeLessThan(left.bottom);
    expect(right.bottom).toBeGreaterThan(left.top);
    await expect(page.locator('#finishBtn')).toBeInViewport({ ratio: 1 });
  });

  test('a comment header puts the author above the line and time, with the actions beside them', async ({ page, request }) => {
    // addComment sends no author; the author row is what this test is about.
    const resp = await request.post('/api/file/comments?path=server.go', {
      data: { start_line: 5, end_line: 5, body: 'Header layout', author: 'Reviewer With A Long Name' },
    });
    expect(resp.ok()).toBeTruthy();
    await loadPage(page);
    const header = (await goSection(page)).locator('.comment-card .comment-header').first();
    await header.scrollIntoViewIfNeeded();

    await expect.poll(() => offscreen(page, '.comment-card')).toEqual([]);
    const author = await rect(header.locator('.comment-author-badge'));
    const lineRef = await rect(header.locator('.comment-line-ref'));
    const time = await rect(header.locator('.comment-time'));
    const actions = await rect(header.locator('.comment-actions'));
    expect(lineRef.top).toBeGreaterThanOrEqual(author.bottom);
    // "Line 5" stays on one line, level with the time.
    expect(lineRef.height).toBeLessThan(24);
    expect(Math.abs(time.top - lineRef.top)).toBeLessThan(6);
    expect(actions.left).toBeGreaterThanOrEqual(Math.max(author.right, time.right));
    expect(actions.top).toBeLessThan(time.bottom);
    expect(actions.bottom).toBeGreaterThan(author.top);
  });
});
