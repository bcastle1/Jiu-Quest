// Local development only. The published site checks the code on the settings service.
export async function verifyAdminCode(code, verifier = import.meta.env.VITE_ADMIN_CODE_VERIFIER) {
  if (!code || !/^[a-f0-9]{32}:[a-f0-9]{64}$/.test(verifier)) return false;
  const [salt, expected] = verifier.split(":");
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: encoder.encode(salt) },
    key,
    256,
  );
  const actual = Array.from(new Uint8Array(bits), byte => byte.toString(16).padStart(2, "0")).join("");
  return actual === expected;
}
