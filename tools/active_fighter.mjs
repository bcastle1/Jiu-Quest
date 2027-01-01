import assert from 'node:assert/strict';

const trigger = page => page.getByRole('combobox', { name: 'Active fighter', exact: true });
export const activeFighterId = page => trigger(page).getAttribute('data-fighter-id');

export async function openFighters(page) {
  await trigger(page).click();
  const options = page.getByRole('listbox', { name: 'Fighters', exact: true })
    .locator('[role="option"][data-fighter-id]');
  await options.first().waitFor();
  return options;
}

export async function fighterNames(page) {
  const options = await openFighters(page);
  const names = await options.locator('bdi').allTextContents();
  await page.keyboard.press('Escape');
  await options.first().waitFor({ state: 'hidden' });
  return names;
}

export async function chooseFighter(page, id) {
  const options = await openFighters(page);
  await options.and(page.locator(`[data-fighter-id="${id}"]`)).click();
  await options.first().waitFor({ state: 'hidden' });
  assert.equal(await activeFighterId(page), id);
}

export async function stancePortrait(card) {
  const layer = card.locator('.stance-card-portrait[style*="blob:"]');
  await layer.waitFor({ state: 'visible' });
  const portrait = await layer.evaluate(async (element) => {
    const image = new Image();
    image.src = getComputedStyle(element).backgroundImage.slice(4, -1).replace(/^["']|["']$/g, '');
    await image.decode();
    // Compare thumbnail pixels, since different blob URLs could hold identical renders.
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 60;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const red = pixels.reduce((sum, value, i) => sum + (i % 4 === 0 ? value : 0), 0) / (pixels.length / 4);
    return { src: image.src, size: [image.naturalWidth, image.naturalHeight], pixels: canvas.toDataURL(), red };
  });
  assert.deepEqual(portrait.size, [480, 600]);
  return portrait;
}

// Compare decoded pixels across the independently rendered Profile and header.
export async function checkActiveStance(page) {
  const header = await stancePortrait(trigger(page));
  const profile = await stancePortrait(page.locator('.gi-and-stance .unreal-stances .image-select-trigger'));
  assert.ok(header.pixels === profile.pixels, 'Active fighter picture matches the selected Profile stance');
  return header;
}
