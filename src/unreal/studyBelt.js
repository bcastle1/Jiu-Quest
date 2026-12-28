import { Color, Float32BufferAttribute } from 'three';

// The four tapes sit at 77–82 cm on the positive-X belt tail in the
// shared rest pose. The opening GLB is Y-up in metres, the study Z-up in cm.
export const onRankBar = (x, heightCm) => x > 0 && heightCm < 84.5;

export function dressOpeningBelt(model, role, look) {
  const [, , , , color, count] = look.split('.');
  const belt = model.getObjectByName(role + 'Belt');
  // The GLB can share the geometry between roles, even with different ranks.
  belt.geometry = belt.geometry.clone();
  const { position } = belt.geometry.attributes;
  const cloth = new Color('#' + color), bar = new Color('#121212');
  const colors = new Float32BufferAttribute(new Float32Array(position.count * 3), 3);
  for (let i = 0; i < position.count; i++) {
    const dark = Number(count) > 0 && onRankBar(position.getX(i), 100 * position.getY(i));
    (dark ? bar : cloth).toArray(colors.array, i * 3);
  }
  belt.geometry.setAttribute('color', colors);
  belt.material.vertexColors = true;
  belt.material.color.set(0xffffff);
  for (let i = 1; i <= 4; i++) {
    const stripe = model.getObjectByName(role + 'BeltStripe_' + i);
    stripe.visible = i <= Number(count);
    stripe.material.color.set(0xf5e8d5);
  }
}
