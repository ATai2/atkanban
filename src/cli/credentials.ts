import type { CliAuthCredential } from "../types";

/** Secret storage IDs must be lowercase alphanumeric with optional dashes. */
export const CLI_AUTH_TOKEN_SECRET = "atkanban-cli-auth-token";
export const CLI_API_KEY_SECRET = "atkanban-cli-api-key";
export const CLI_AUTH_FILE_SECRET = "atkanban-cli-auth-file";

/** Minimal contract of Obsidian's app.secretStorage (available since 1.11.4). */
export interface SecretStore {
  getSecret(id: string): string | null;
  setSecret(id: string, value: string): void;
  listSecrets?(): string[];
  deleteSecret?(id: string): void;
}

export interface CliCredentialStatus {
  available: boolean;
  authToken: boolean;
  apiKey: boolean;
  authFile: boolean;
}

function normalize(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function usableStore(store: SecretStore | null | undefined): store is SecretStore {
  return !!store && typeof store.getSecret === "function" && typeof store.setSecret === "function";
}

/** Reads credentials from OS-backed secret storage; never from data.json. */
export function readCliAuth(store?: SecretStore | null): CliAuthCredential {
  if (!usableStore(store)) {
    return {};
  }
  try {
    const authToken = normalize(store.getSecret(CLI_AUTH_TOKEN_SECRET));
    const apiKey = normalize(store.getSecret(CLI_API_KEY_SECRET));
    const authFilePath = normalize(store.getSecret(CLI_AUTH_FILE_SECRET));
    const auth: CliAuthCredential = {};
    if (authToken) auth.authToken = authToken;
    if (apiKey) auth.apiKey = apiKey;
    if (authFilePath) auth.authFilePath = authFilePath;
    return auth;
  } catch {
    return {};
  }
}

export function getCredentialStatus(store?: SecretStore | null): CliCredentialStatus {
  if (!usableStore(store)) {
    return { available: false, authToken: false, apiKey: false, authFile: false };
  }
  try {
    return {
      available: true,
      authToken: normalize(store.getSecret(CLI_AUTH_TOKEN_SECRET)) !== "",
      apiKey: normalize(store.getSecret(CLI_API_KEY_SECRET)) !== "",
      authFile: normalize(store.getSecret(CLI_AUTH_FILE_SECRET)) !== "",
    };
  } catch {
    return { available: false, authToken: false, apiKey: false, authFile: false };
  }
}

export type CredentialKind = "token" | "apiKey" | "authFile";

const CREDENTIAL_SECRETS: Record<CredentialKind, string> = {
  token: CLI_AUTH_TOKEN_SECRET,
  apiKey: CLI_API_KEY_SECRET,
  authFile: CLI_AUTH_FILE_SECRET,
};

function secretId(kind: CredentialKind): string {
  return CREDENTIAL_SECRETS[kind];
}

/** The CLI ignores non-absolute CODEBUDDY_AUTH_FILE_PATH values, so reject them early. */
function validateCredential(kind: CredentialKind, value: string): void {
  if (kind === "authFile" && !value.startsWith("/")) {
    throw new Error("凭据文件路径需为绝对路径（以 / 开头）");
  }
}

/**
 * Stores one credential in secret storage. Returns false when the value is blank
 * (meaning "keep the existing value unchanged").
 */
export function saveCliCredential(
  store: SecretStore | null | undefined,
  kind: CredentialKind,
  raw: string,
): boolean {
  const value = normalize(raw);
  if (!value) {
    return false;
  }
  validateCredential(kind, value);
  if (!usableStore(store)) {
    throw new Error("当前 Obsidian 版本不支持密钥存储（需 1.11.4 及以上）");
  }
  store.setSecret(secretId(kind), value);
  return true;
}

/** Removes all stored CLI credentials from secret storage. */
export function clearCliCredentials(store?: SecretStore | null): void {
  if (!usableStore(store)) {
    return;
  }
  for (const id of [CLI_AUTH_TOKEN_SECRET, CLI_API_KEY_SECRET, CLI_AUTH_FILE_SECRET]) {
    if (typeof store.deleteSecret === "function") {
      store.deleteSecret(id);
    } else {
      store.setSecret(id, "");
    }
  }
}

/**
 * Moves legacy plaintext credentials (cliAuthToken / cliApiKey) out of
 * data.json into secret storage. Returns true when the settings object changed,
 * so callers can persist the cleaned settings. A value is only deleted from the
 * settings object after it has been stored successfully.
 */
export function migrateLegacyCredentials(
  store: SecretStore | null | undefined,
  settings: Record<string, unknown>,
): boolean {
  let changed = false;
  const pairs: Array<[string, CredentialKind]> = [
    ["cliAuthToken", "token"],
    ["cliApiKey", "apiKey"],
  ];
  for (const [field, kind] of pairs) {
    if (!(field in settings)) {
      continue;
    }
    const raw = settings[field];
    const value = normalize(raw);
    if (!value) {
      delete settings[field];
      changed = true;
      continue;
    }
    try {
      if (saveCliCredential(store, kind, value)) {
        delete settings[field];
        changed = true;
      }
    } catch {
      // Keep the original value in place so it is not lost; the settings page
      // will show that secret storage is unavailable.
    }
  }
  return changed;
}
