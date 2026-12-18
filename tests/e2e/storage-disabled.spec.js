const { test, expect } = require('@playwright/test');
const { uniqueId } = require('./helpers');

async function denyLocalStorage(page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); },
    });
  });
}

test.describe('storage availability degradation', () => {
  test('localStorage exceptions do not blank the app shell or block theme switching', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await denyLocalStorage(page);

    await page.goto('/#/market');
    await expect(page.locator('#nav')).toContainText('マーケット');
    await expect(page.locator('#auth-actions')).toContainText('ログイン');
    await expect(page.locator('#app')).toContainText('GPUマーケット');
    await expect(page.locator('#toasts')).toContainText('ログイン状態とテーマは保存されません');

    await page.click('#theme-toggle');
    const changedTheme = await page.locator('html').getAttribute('data-theme');
    expect(changedTheme).not.toBe('');

    await page.reload();
    await expect(page.locator('#nav')).toContainText('マーケット');
    await expect(page.locator('html')).toHaveAttribute('data-theme', '');
    expect(pageErrors).toEqual([]);
  });


  test('registration login works in memory but is not restored after reload when storage is denied', async ({ page }) => {
    await denyLocalStorage(page);
    const id = uniqueId();
    const username = `storage${id}`.slice(0, 28);

    await page.goto('/#/register');
    await page.fill('#reg-username', username);
    await page.fill('#reg-email', `${username}@example.com`);
    await page.fill('#reg-password', 'Test1234!');
    await page.fill('#reg-password-confirm', 'Test1234!');
    await page.click('button[type="submit"]');

    await page.waitForFunction(() => location.hash === '#/market', { timeout: 8000 });
    await expect(page.locator('#nav a[href="#/orders"]')).toBeVisible();
    await expect(page.locator('#auth-actions')).toContainText(username);

    await page.reload();
    await expect(page.locator('#nav a[href="#/orders"]')).toHaveCount(0);
    await expect(page.locator('#auth-actions')).toContainText('ログイン');
  });

  test('theme selection persists across reloads when localStorage works', async ({ page }) => {
    await page.goto('/#/market');
    await page.click('#theme-toggle');
    const selectedTheme = await page.locator('html').getAttribute('data-theme');
    expect(selectedTheme).not.toBe('');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', selectedTheme);
  });
});
