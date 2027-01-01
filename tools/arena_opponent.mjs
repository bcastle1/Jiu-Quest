import assert from 'node:assert/strict';

export const opponentChooser = page => page.getByRole('combobox', { name: 'Choose opponent', exact: true });
export const selectedOpponentId = page => opponentChooser(page).getAttribute('data-opponent-id');

export async function openOpponentList(page) {
  const trigger = opponentChooser(page);
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  const options = page.getByRole('listbox').locator('[role="option"][data-opponent-id]');
  await options.first().waitFor();
  return options;
}

export async function chooseOpponent(page, id) {
  const options = await openOpponentList(page);
  await options.and(page.locator(`[data-opponent-id="${id}"]`)).click();
  await options.first().waitFor({ state: 'hidden' });
  assert.equal(await selectedOpponentId(page), id);
}
