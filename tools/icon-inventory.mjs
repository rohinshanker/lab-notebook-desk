// Filename-only inventory of file suffixes under a directory tree.
//
// Reads directory entries and file names only, never file contents (the one
// exception: a `.git` *file* is read to tell a linked worktree from a
// submodule). Symbolic links are not followed. Names of extensionless files
// and dotfiles are kept in memory for classification; callers decide whether
// to print them.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Directory names skipped wherever they occur, grouped by reason. */
export const PRUNED_DIRECTORIES = Object.freeze({
  vcs: [".git", ".hg", ".svn"],
  dependencies: ["node_modules", "bower_components", "site-packages", "vendor", ".venv", "venv"],
  caches: [
    "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".cache",
    ".ipynb_checkpoints", ".tox", ".nox", ".snakemake", ".quarto", ".parcel-cache",
  ],
  "tool-sessions": [".playwright-cli", ".playwright-mcp"],
});

/** File names that are operating-system metadata, not lab files. */
export const OS_METADATA_FILES = Object.freeze([".ds_store", "thumbs.db", "desktop.ini", "icon\r"]);

/**
 * Trailing tokens that wrap another format: compression, index and checksum
 * sidecars. `reads.fastq.gz` keys as `.fastq.gz`, `calls.vcf.gz.tbi` as
 * `.vcf.gz.tbi`.
 */
export const WRAPPER_SUFFIXES = Object.freeze([
  "gz", "bgz", "bz2", "xz", "zst", "lz4",
  "bai", "crai", "csi", "tbi", "fai", "gzi",
  "md5", "sha1", "sha256",
]);

const MAX_COMPOUND_TOKENS = 3;
const TOKEN = /^[a-z0-9][a-z0-9_+-]{0,11}$/;
const WRAPPERS = new Set(WRAPPER_SUFFIXES);

const isExtensionToken = (token) => TOKEN.test(token) && /[a-z]/.test(token);

/**
 * Classifies one file name.
 *
 * @param {string} fileName base name, any case
 * @returns {{category: "extension"|"dotfile"|"extensionless"|"os-metadata",
 *   extension: string, suffix: string}} `extension` is the last token
 *   (".gz"); `suffix` is the compound key (".fastq.gz") or equals
 *   `extension`. Both are "" when the name has no usable extension.
 */
export function classifyFileName(fileName) {
  const lower = String(fileName).toLowerCase();
  if (OS_METADATA_FILES.includes(lower) || lower.startsWith("._")) {
    return { category: "os-metadata", extension: "", suffix: "" };
  }
  const stem = lower.replace(/^\.+/, "");
  const parts = stem.split(".");
  if (parts.length < 2 || !isExtensionToken(parts.at(-1))) {
    const category = lower.startsWith(".") ? "dotfile" : "extensionless";
    return { category, extension: "", suffix: "" };
  }
  const tokens = [parts.at(-1)];
  // Extend only through wrappers, and always leave a non-empty base name.
  while (
    tokens.length < MAX_COMPOUND_TOKENS &&
    WRAPPERS.has(tokens[0]) &&
    parts.length - tokens.length >= 2 &&
    isExtensionToken(parts.at(-1 - tokens.length))
  ) {
    tokens.unshift(parts.at(-1 - tokens.length));
  }
  return {
    category: "extension",
    extension: "." + tokens.at(-1),
    suffix: "." + tokens.join("."),
  };
}

/**
 * Returns the pruning reason for a directory, or "" to descend into it.
 *
 * @param {string} directoryName base name of the directory
 * @param {string} gitFileText contents of `<dir>/.git` when it is a file
 * @param {string[]} exclude extra directory names to skip
 */
export function pruneReason(directoryName, gitFileText = "", exclude = []) {
  if (exclude.includes(directoryName)) return "excluded";
  for (const [reason, names] of Object.entries(PRUNED_DIRECTORIES)) {
    if (names.includes(directoryName)) return reason;
  }
  // A linked worktree duplicates its main checkout; a submodule does not.
  if (/^gitdir:.*[\\/]worktrees[\\/]/m.test(gitFileText)) return "linked-worktree";
  return "";
}

const readGitFile = (directory) => {
  try {
    return readFileSync(join(directory, ".git"), "utf8");
  } catch {
    return "";
  }
};

const increment = (counts, key) => counts.set(key, (counts.get(key) ?? 0) + 1);

/**
 * Walks `root` and counts file suffixes.
 *
 * @param {string} root directory to scan
 * @param {{exclude?: string[]}} options extra directory names to prune
 * @returns {{files: number, categories: Map<string, number>,
 *   suffixes: Map<string, number>, extensions: Map<string, number>,
 *   pruned: Map<string, number>, unreadable: number,
 *   names: Map<string, number>}} `names` counts lowercased names of
 *   extensionless files and dotfiles.
 */
export function scanTree(root, { exclude = [] } = {}) {
  const result = {
    files: 0,
    categories: new Map(),
    suffixes: new Map(),
    extensions: new Map(),
    pruned: new Map(),
    unreadable: 0,
    names: new Map(),
  };
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop();
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      result.unreadable += 1;
      continue;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        const gitText = entry.name === ".git" ? "" : readGitFile(path);
        const reason = pruneReason(entry.name, gitText, exclude);
        if (reason) increment(result.pruned, reason);
        else pending.push(path);
      } else if (entry.isFile()) {
        if (entry.name === ".git") continue; // worktree/submodule pointer
        const info = classifyFileName(entry.name);
        result.files += 1;
        increment(result.categories, info.category);
        if (info.category === "extension") {
          increment(result.suffixes, info.suffix);
          increment(result.extensions, info.extension);
        } else if (info.category !== "os-metadata") {
          increment(result.names, entry.name.toLowerCase());
        }
      }
    }
  }
  return result;
}

/** Sorts a count map by descending count, then by key. */
export const sortedCounts = (counts) =>
  [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
