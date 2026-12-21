// Verifies a "Sign in with Apple" identity token (RS256 JWT) against Apple's published keys.
export type AppleClaims = { sub: string; email?: string; email_verified?: boolean | string; nonce?: string };

const decode = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json = (s: string) => JSON.parse(new TextDecoder().decode(decode(s)));

export async function verifyAppleToken(token: string, audience: string, nonceHash: string, keys?: any[]): Promise<AppleClaims | null> {
  try {
    const [h, p, s] = token.split(".");
    const header = json(h), claims = json(p);
    if (header.alg !== "RS256") return null;
    keys ??= ((await (await fetch("https://appleid.apple.com/auth/keys", { cf: { cacheTtl: 3600 } } as RequestInit)).json()) as { keys: any[] }).keys;
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decode(s), new TextEncoder().encode(`${h}.${p}`)))) return null;
    if (claims.iss !== "https://appleid.apple.com" || claims.aud !== audience || !(claims.exp * 1000 > Date.now())) return null;
    if (claims.nonce !== nonceHash || !claims.sub) return null;
    return claims;
  } catch {
    return null;
  }
}
