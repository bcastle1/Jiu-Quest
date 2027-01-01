export const minPasswordLength = 8;
export const passwordHint = `Use at least ${minPasswordLength} characters.`;

// Count Unicode characters consistently in the browser and account service.
export function passwordError(value) {
  if (typeof value !== 'string' || Array.from(value).length < minPasswordLength) return passwordHint;
  if (new TextEncoder().encode(value).length > 72) return 'Use 72 bytes or fewer. Some characters take more than one byte.';
  return '';
}
