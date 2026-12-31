// Opening the review panel the way an owner does, on a desktop or from the phone buttons.
import { expect, type Page } from '@playwright/test';

export async function openTab(page: Page, name: 'questions' | 'notes' | 'messages') {
  const tab = page.locator(`#tab-${name}`);
  await page.locator(`#tab-${name}:visible, #phoneQuestions:visible`).waitFor();
  if (!(await tab.isVisible())) await page.locator('#phoneQuestions').click();
  await tab.click();
}

export async function openOutbox(page: Page) {
  await page.locator('#outboxBtn:visible, #phoneOutbox:visible').click();
  await expect(page.locator('#outbox')).toBeVisible();
}
