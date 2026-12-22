import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const googleScopes = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/calendar.events",
];

export function getGoogleConfig() {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, APP_BASE_URL } = process.env;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !APP_BASE_URL) {
    throw new Error("Configure GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and APP_BASE_URL first.");
  }
  const baseUrl = new URL(APP_BASE_URL);
  if (baseUrl.protocol !== "https:" && baseUrl.hostname !== "localhost") {
    throw new Error("APP_BASE_URL must use HTTPS (or localhost during development).");
  }
  return {
    clientId: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    baseUrl: baseUrl.origin,
    redirectUri: new URL("/auth/google/callback", baseUrl).toString(),
  };
}

export function createOAuthState() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { state: randomBytes(32).toString("base64url"), verifier, challenge };
}

export function createGoogleAuthorizationUrl({ state, challenge, purpose }) {
  const config = getGoogleConfig();
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: purpose === "signin" ? "openid email profile" : `openid email profile ${googleScopes.join(" ")}`,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    access_type: "offline",
    include_granted_scopes: "true",
    ...(purpose === "workspace" ? { prompt: "consent" } : {}),
  }).toString();
  return url.toString();
}

export async function exchangeGoogleCode(code, verifier) {
  const config = getGoogleConfig();
  return googleRequest("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
}

function encryptionKey() {
  const value = process.env.TOKEN_ENCRYPTION_KEY || "";
  if (!/^[\da-f]{64}$/i.test(value)) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be a 32-byte (64-character) hex value.");
  }
  return Buffer.from(value, "hex");
}

export function encryptSecret(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
}

export function decryptSecret(value) {
  const [iv, tag, encrypted] = value.split(".").map((part) => Buffer.from(part, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

async function googleRequest(url, options = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), ...options });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`Google returned an unreadable response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    const message = payload.error_description || payload.error?.message || payload.error || `HTTP ${response.status}`;
    const error = new Error(`Google API error: ${String(message).slice(0, 500)}`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

export async function getGoogleProfile(accessToken) {
  return googleRequest("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: `Bearer ${accessToken}` },
  });
}

export async function refreshGoogleAccessToken(refreshToken) {
  const config = getGoogleConfig();
  return googleRequest("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
}

export async function googleApiRequest(accessToken, url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
    signal: AbortSignal.timeout(20_000),
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    if (!response.ok) throw new Error(`Google API request failed (HTTP ${response.status}).`);
    return {};
  }
  if (!response.ok) {
    const message = payload.error?.message || `HTTP ${response.status}`;
    const error = new Error(`Google API error: ${String(message).slice(0, 500)}`);
    error.status = response.status;
    throw error;
  }
  return payload;
}
