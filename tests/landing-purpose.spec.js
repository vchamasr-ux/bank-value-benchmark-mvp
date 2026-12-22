import { test, expect } from '@playwright/test';
test('BankValue landing states the actual maximum report history consistently', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Benchmark Your Bank Performance.' })).toBeVisible();
  await expect(page.getByText('Up to 20', { exact: true })).toBeVisible();
  await expect(page.getByText(/Review up to 20 quarters of published Call Report data/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Bank name search' })).toBeVisible();
});
