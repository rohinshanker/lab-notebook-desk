/** Prefix browser storage keys for a workspace created with desk.py init. */
export function workspaceStorageKey(key) {
  const id = globalThis.document?.querySelector('meta[name="desk-workspace"]')?.content;
  return id ? "desk-workspace:" + id + ":" + key : key;
}
