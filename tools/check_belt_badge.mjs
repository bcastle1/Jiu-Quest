import assert from 'node:assert/strict';

// The rank panel occupies the entire end of the badge, even without tape.
export async function checkBeltTip(panel) {
  const tip = await panel.evaluate(el => {
    const belt = el.parentElement;
    const outer = belt.getBoundingClientRect();
    const inner = el.getBoundingClientRect();
    return {
      edges: ['top', 'right', 'bottom'].map(edge => Math.abs(outer[edge] - inner[edge])),
      overflow: getComputedStyle(belt).overflow,
      cloth: getComputedStyle(belt, '::before').backgroundColor,
    };
  });
  assert.ok(tip.edges.every(gap => gap < 0.05), 'No exposed band of belt color around the panel');
  assert.match(tip.overflow, /^(hidden|clip)$/, 'Clip the panel to the rounded belt tip');
  assert.notEqual(tip.cloth, 'rgba(0, 0, 0, 0)', 'The belt cloth still has color');
}
