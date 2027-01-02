import assert from 'node:assert/strict';
import { allMoves } from '../src/data/curriculum.js';

// The fixture supplies a single legal throw, a fixed rival difficulty and no
// variance. Play both exchanges through the UI so the engine owns the result.
export async function playToMount(page, top) {
  const button = name => page.getByRole('button', { name, exact: true });
  const choose = async id => {
    const move = page.locator('.combat-moves button:enabled[data-move-id="' + id + '"]');
    // Keep the target above the phone's sticky navigation during the tap.
    await move.evaluate(button => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await move.click();
  };
  const prepare = async position => {
    await button('Prepare Next Action').waitFor();
    assert.equal(await page.locator('.arena-outcome').getAttribute('data-end-position'), position);
    await button('Prepare Next Action').click();
  };
  const hip = allMoves.find(move => move.id === 'hip-toss');
  await choose(hip.id);
  const cards = page.locator('.order-stack .order-card');
  const order = top ? hip.steps : [...hip.steps].reverse();
  for (const [to, step] of order.entries()) {
    const from = (await cards.locator('> p').allTextContents()).indexOf(step);
    assert.ok(from >= to, step);
    for (let i = from; i > to; i--) await cards.nth(i).getByRole('button', { name: /^Move step \d+ up:/ }).click();
  }
  await button('Submit sequence').click();
  await prepare(top ? 'side-top' : 'side-bottom');
  await choose(top ? 'arena-mount' : 'arena-recover');
  await prepare(top ? 'mount-top' : 'mount-bottom');
}
