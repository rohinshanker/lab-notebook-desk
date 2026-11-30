// Contract tests for public/file-icons.js. Run: node --test tests/
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { FILE_TYPES, resolveFileIcon } from "../public/file-icons.js";

const PUBLIC = fileURLToPath(new URL("../public", import.meta.url));
const idOf = (entry) => resolveFileIcon(entry).id;

test("FILE_TYPES rows follow the exported shape", () => {
  assert.ok(Object.isFrozen(FILE_TYPES));
  for (const type of FILE_TYPES) {
    assert.deepEqual(Object.keys(type), ["id", "label", "src", "extensions", "names"]);
    assert.ok(Object.isFrozen(type) && Object.isFrozen(type.extensions));
    assert.match(type.src, /^\/assets\/icons\/[A-Za-z0-9_.-]+\.ico$/);
    assert.ok(existsSync(PUBLIC + type.src), type.src);
    for (const extension of type.extensions) {
      assert.match(extension, /^\.[a-z0-9][a-z0-9_+.-]*$/, extension);
    }
    for (const name of type.names) assert.equal(name, name.toLowerCase());
  }
});

test("ids, icons, extensions and names are unique", () => {
  const all = (pick) => FILE_TYPES.flatMap(pick);
  for (const values of [
    all((type) => [type.id]),
    all((type) => [type.src]),
    all((type) => type.extensions),
    all((type) => type.names),
  ]) {
    assert.equal(new Set(values).size, values.length);
  }
});

test("Benchling kinds and fallbacks exist", () => {
  const ids = FILE_TYPES.map((type) => type.id);
  for (const id of ["folder", "note", "protocol", "sequence", "file", "unknown"]) {
    assert.ok(ids.includes(id), id);
  }
});

test("resolveFileIcon returns a fresh {id, label, src}", () => {
  const first = resolveFileIcon({ kind: "Note" });
  assert.deepEqual(first, { id: "note", label: "Note", src: "/assets/icons/note.ico" });
  first.id = "changed";
  assert.equal(idOf({ kind: "Note" }), "note");
});

test("folder wins over every other signal", () => {
  assert.equal(idOf({ type: "folder", name: "reads.fastq.gz", kind: "Note" }), "folder");
  assert.equal(idOf({ kind: "Folder", name: "x.gb" }), "folder");
  assert.equal(idOf({ type: " FOLDER " }), "folder");
});

test("record kinds win over title text", () => {
  assert.equal(idOf({ type: "document", kind: "Note", name: "results.csv" }), "note");
  assert.equal(idOf({ kind: "Protocol", name: "Protocol v1.2" }), "protocol");
  assert.equal(idOf({ kind: "Sequence", name: "pUC19.gb" }), "sequence");
  assert.equal(idOf({ kind: "sequence" }), "sequence");
  assert.equal(idOf({ kind: "FASTA sequences" }), "fasta", "labels match too");
});

test("file names beat the generic File kind", () => {
  assert.equal(idOf({ kind: "File", name: "pUC19.gb" }), "genbank");
  assert.equal(idOf({ type: "file", name: "R1.fastq.gz" }), "reads");
  assert.equal(idOf({ kind: "File", name: "mystery" }), "file");
  assert.equal(idOf({ type: "file" }), "file");
});

test("the most specific compound suffix wins", () => {
  assert.equal(idOf({ name: "R1_001.FASTQ.GZ" }), "reads");
  assert.equal(idOf({ name: "bundle.tar.gz" }), "archive");
  assert.equal(idOf({ name: "notes.gz" }), "archive");
  assert.equal(idOf({ name: "calls.vcf.gz" }), "variants");
  assert.equal(idOf({ name: "calls.vcf.gz.tbi" }), "index");
  assert.equal(idOf({ name: "reads.bam.bai" }), "index");
  assert.equal(idOf({ name: "manifest.json.sha256" }), "checksum");
  assert.equal(idOf({ name: "stack.ome.tif" }), "micrograph");
  assert.equal(idOf({ name: "proteins.gp" }), "genbank");
});

test("whole-name conventions and dotfiles", () => {
  assert.equal(idOf({ name: "Makefile" }), "workflow");
  assert.equal(idOf({ name: "Snakefile" }), "workflow");
  assert.equal(idOf({ name: "SHA256SUMS" }), "checksum");
  assert.equal(idOf({ name: "LICENSE" }), "text");
  assert.equal(idOf({ name: ".gitignore" }), "config");
  assert.equal(idOf({ name: ".command.sh" }), "shell", "dotfile with extension");
  assert.equal(idOf({ name: "stderr" }), "log");
});

test("bare suffixes and unrecognized input fall back to unknown", () => {
  assert.equal(idOf({ name: ".gz" }), "unknown");
  assert.equal(idOf({ name: "gz" }), "unknown");
  assert.equal(idOf({ name: "Tray 12 / 34 sample layout" }), "unknown");
  assert.equal(idOf({ kind: "Worklist" }), "unknown");
  assert.equal(idOf({}), "unknown");
  assert.equal(idOf(), "unknown");
  assert.equal(idOf({ name: null, kind: undefined, type: null }), "unknown");
});
