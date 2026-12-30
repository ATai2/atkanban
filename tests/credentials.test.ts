import assert from "node:assert/strict";
import test from "node:test";
import {
  CLI_API_KEY_SECRET,
  CLI_AUTH_FILE_SECRET,
  CLI_AUTH_TOKEN_SECRET,
  clearCliCredentials,
  getCredentialStatus,
  migrateLegacyCredentials,
  readCliAuth,
  saveCliCredential,
  type SecretStore,
} from "../src/cli/credentials";

function fakeStore(initial: Record<string, string> = {}): SecretStore & { data: Record<string, string> } {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getSecret(id) { return id in data ? data[id] : null; },
    setSecret(id, value) { data[id] = value; },
    listSecrets() { return Object.keys(data); },
  };
}

test("credentials are read from secret storage with trimming and ignore blank values", () => {
  const store = fakeStore({ [CLI_AUTH_TOKEN_SECRET]: "  tok-1  ", [CLI_API_KEY_SECRET]: "   " });
  assert.deepEqual(readCliAuth(store), { authToken: "tok-1" });
  assert.deepEqual(readCliAuth(fakeStore()), {});
  assert.deepEqual(readCliAuth(null), {});
  assert.deepEqual(getCredentialStatus(store), { available: true, authToken: true, apiKey: false, authFile: false });
});

test("saving blank keeps existing credentials and saving a value stores only in secret storage", () => {
  const store = fakeStore({ [CLI_AUTH_TOKEN_SECRET]: "old" });
  assert.equal(saveCliCredential(store, "token", "   "), false);
  assert.equal(store.data[CLI_AUTH_TOKEN_SECRET], "old");
  assert.equal(saveCliCredential(store, "token", " new-token "), true);
  assert.equal(saveCliCredential(store, "apiKey", "key-2"), true);
  assert.deepEqual(readCliAuth(store), { authToken: "new-token", apiKey: "key-2" });
  assert.equal(store.data[CLI_AUTH_TOKEN_SECRET], "new-token");
  assert.throws(() => saveCliCredential(null, "token", "x"), /不支持密钥存储/);
  assert.equal(saveCliCredential(null, "token", "  "), false);
});

test("clearing removes both credentials from secret storage", () => {
  const store = fakeStore({ [CLI_AUTH_TOKEN_SECRET]: "t", [CLI_API_KEY_SECRET]: "k" });
  clearCliCredentials(store);
  assert.deepEqual(readCliAuth(store), {});
  assert.deepEqual(getCredentialStatus(store), { available: true, authToken: false, apiKey: false, authFile: false });

  const deleted: string[] = [];
  const deletingStore: SecretStore = {
    ...fakeStore({ [CLI_AUTH_TOKEN_SECRET]: "t", [CLI_API_KEY_SECRET]: "k" }),
    deleteSecret(id) { deleted.push(id); delete (this as unknown as { data: Record<string, string> }).data[id]; },
  };
  clearCliCredentials(deletingStore);
  assert.deepEqual(deleted, [CLI_AUTH_TOKEN_SECRET, CLI_API_KEY_SECRET, CLI_AUTH_FILE_SECRET]);
  assert.deepEqual(readCliAuth(deletingStore), {});
});

test("legacy plaintext settings migrate into secret storage and are stripped", () => {
  const store = fakeStore();
  const settings: Record<string, unknown> = {
    cliPath: "/bin/codebuddy",
    cliAuthToken: " legacy-token ",
    cliApiKey: "legacy-key",
  };
  assert.equal(migrateLegacyCredentials(store, settings), true);
  assert.deepEqual(settings, { cliPath: "/bin/codebuddy" });
  assert.equal(JSON.stringify(settings).includes("legacy"), false);
  assert.deepEqual(readCliAuth(store), { authToken: "legacy-token", apiKey: "legacy-key" });

  const emptyLegacy: Record<string, unknown> = { cliAuthToken: "", cliApiKey: "  " };
  const store2 = fakeStore();
  assert.equal(migrateLegacyCredentials(store2, emptyLegacy), true);
  assert.deepEqual(emptyLegacy, {});
  assert.deepEqual(store2.data, {});

  const clean: Record<string, unknown> = { cliPath: "/bin/codebuddy" };
  assert.equal(migrateLegacyCredentials(store2, clean), false);
});

test("legacy values are kept in place when secret storage is unavailable", () => {
  const settings: Record<string, unknown> = { cliAuthToken: "legacy-token" };
  assert.equal(migrateLegacyCredentials(null, settings), false);
  assert.equal(settings.cliAuthToken, "legacy-token");
  assert.deepEqual(getCredentialStatus(null), { available: false, authToken: false, apiKey: false, authFile: false });
});

test("auth file path is stored like other credentials and must be absolute", () => {
  const store = fakeStore();
  assert.equal(saveCliCredential(store, "authFile", "   "), false);
  assert.throws(() => saveCliCredential(store, "authFile", " relative/auth.json "), /绝对路径/);
  assert.equal(saveCliCredential(store, "authFile", " /Users/me/auth.json "), true);
  assert.deepEqual(readCliAuth(store), { authFilePath: "/Users/me/auth.json" });
  assert.deepEqual(getCredentialStatus(store), { available: true, authToken: false, apiKey: false, authFile: true });
  clearCliCredentials(store);
  assert.deepEqual(readCliAuth(store), {});
  assert.deepEqual(getCredentialStatus(store), { available: true, authToken: false, apiKey: false, authFile: false });
});
