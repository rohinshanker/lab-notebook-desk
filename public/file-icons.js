// File-type icons for Notebook Desk. Contract and tools: docs/file-icons.md.
//
// FILE_TYPES: frozen array of {id, label, src, extensions, names}.
//   extensions  lowercase suffixes with a leading dot, compound ones included
//               (".fastq.gz", ".vcf.gz.tbi").
//   names       whole file names matched case-insensitively ("makefile").
//   src         root-relative icon URL under /assets/icons/.
//
// resolveFileIcon({name, kind, type}) -> {id, label, src}, in this order:
//   1. folder         `type` or `kind` is "folder"
//   2. record kind    `kind` names a type by id or label (Note, Protocol,
//                     Sequence); record titles are not file names
//   3. whole name     an exact `names` entry
//   4. suffix         the longest matching extension (".fastq.gz" over ".gz")
//   5. generic file   `type` or `kind` is "file"
//   6. unknown
//
// The TYPE_TABLE block is rewritten by `node tools/icons.mjs add-*`; hand
// edits are fine and `node tools/icons.mjs check` reports non-canonical ones.

const ICON_ROOT = "/assets/icons/";

// BEGIN TYPE_TABLE
const TYPE_TABLE = [
  {
    id: "folder",
    label: "Folder",
    icon: "directory_closed.ico",
    extensions: [],
    names: [],
  },
  {
    id: "note",
    label: "Note",
    icon: "note.ico",
    extensions: [],
    names: [],
  },
  {
    id: "protocol",
    label: "Protocol",
    icon: "catalog.ico",
    extensions: [],
    names: [],
  },
  {
    id: "sequence",
    label: "Sequence",
    icon: "regedit_string.ico",
    extensions: [],
    names: [],
  },
  {
    id: "genbank",
    label: "Annotated sequence",
    icon: "expand_hierarchial_array.ico",
    extensions: [".dna", ".embl", ".gb", ".gb.gz", ".gbff", ".gbff.gz", ".gbk",
      ".gbk.gz", ".gp", ".gpff", ".gpff.gz"],
    names: [],
  },
  {
    id: "fasta",
    label: "FASTA sequences",
    icon: "regedit_binary.ico",
    extensions: [".fa", ".fa.gz", ".faa", ".faa.gz", ".fas", ".fasta",
      ".fasta.gz", ".ffn", ".fna", ".fna.gz", ".frn"],
    names: [],
  },
  {
    id: "reads",
    label: "Sequencing reads",
    icon: "filepack.ico",
    extensions: [".fastq", ".fastq.bz2", ".fastq.gz", ".fq", ".fq.bz2",
      ".fq.gz"],
    names: [],
  },
  {
    id: "alignment",
    label: "Read alignment",
    icon: "bar_graph.ico",
    extensions: [".bam", ".cram", ".sam", ".sam.gz"],
    names: [],
  },
  {
    id: "msa",
    label: "Multiple alignment",
    icon: "graphedit_file_2.ico",
    extensions: [".a3m", ".afa", ".aln", ".clustal", ".msa", ".phy", ".phylip",
      ".sto", ".stockholm"],
    names: [],
  },
  {
    id: "tree",
    label: "Phylogenetic tree",
    icon: "tree.ico",
    extensions: [".newick", ".nex", ".nexus", ".nwk", ".tre", ".tree",
      ".treefile"],
    names: [],
  },
  {
    id: "annotation",
    label: "Genome annotation",
    icon: "signature.ico",
    extensions: [".bed", ".bed.gz", ".gaf", ".gaf.gz", ".gff", ".gff.gz",
      ".gff3", ".gff3.gz", ".goa", ".gtf", ".gtf.gz"],
    names: [],
  },
  {
    id: "variants",
    label: "Variant calls",
    icon: "wia_img_check.ico",
    extensions: [".bcf", ".vcf", ".vcf.bgz", ".vcf.gz"],
    names: [],
  },
  {
    id: "index",
    label: "Index",
    icon: "key_gray.ico",
    extensions: [".bai", ".bam.bai", ".bt2", ".crai", ".csi", ".ebwt", ".fai",
      ".fasta.fai", ".gzi", ".idx", ".tbi", ".vcf.gz.tbi"],
    names: [],
  },
  {
    id: "trace",
    label: "Sanger trace",
    icon: "amplify.ico",
    extensions: [".ab1", ".abi", ".scf"],
    names: [],
  },
  {
    id: "rna-structure",
    label: "RNA structure",
    icon: "network.ico",
    extensions: [".bpseq", ".ct", ".dbn"],
    names: [],
  },
  {
    id: "molecule",
    label: "Molecular structure",
    icon: "ole.ico",
    extensions: [".cif", ".cif.gz", ".mmcif", ".mol2", ".pdb", ".pdb.gz",
      ".sdf"],
    names: [],
  },
  {
    id: "mass-spec",
    label: "Mass spectrometry",
    icon: "chart1.ico",
    extensions: [".mgf", ".mzid", ".mzid.gz", ".mzml", ".mztab", ".mztab.gz",
      ".mzxml"],
    names: [],
  },
  {
    id: "table",
    label: "Data table",
    icon: "program_manager.ico",
    extensions: [".csv", ".csv.gz", ".psv", ".soft", ".soft.gz", ".tab",
      ".tsv", ".tsv.gz"],
    names: [],
  },
  {
    id: "spreadsheet",
    label: "Spreadsheet",
    icon: "appwizard.ico",
    extensions: [".ods", ".xls", ".xls.gz", ".xlsm", ".xlsx"],
    names: [],
  },
  {
    id: "json",
    label: "JSON data",
    icon: "regedit_file.ico",
    extensions: [".json", ".json.gz", ".jsonc", ".jsonl", ".jsonl.gz",
      ".ndjson"],
    names: [],
  },
  {
    id: "xml",
    label: "XML data",
    icon: "xml.ico",
    extensions: [".xml", ".xml.gz", ".xsd"],
    names: [],
  },
  {
    id: "raw-data",
    label: "Raw data",
    icon: "cassette_tape.ico",
    extensions: [".bin", ".dat", ".raw"],
    names: [],
  },
  {
    id: "arrays",
    label: "Array data",
    icon: "memory.ico",
    extensions: [".feather", ".h5", ".hdf5", ".mat", ".npy", ".npz",
      ".parquet", ".pickle", ".pkl", ".rda", ".rdata", ".rds"],
    names: [],
  },
  {
    id: "database",
    label: "Database",
    icon: "cylinder_database.ico",
    extensions: [".db", ".duckdb", ".sqlite", ".sqlite-shm", ".sqlite-wal",
      ".sqlite3"],
    names: [],
  },
  {
    id: "report",
    label: "Summary or report",
    icon: "bar_graph_default.ico",
    extensions: [".metadata", ".report", ".stats", ".summary"],
    names: [],
  },
  {
    id: "config",
    label: "Configuration",
    icon: "file_gears.ico",
    extensions: [".cfg", ".conf", ".config", ".ini", ".lock", ".properties",
      ".toml", ".yaml", ".yml"],
    names: [".dockerignore", ".editorconfig", ".gitattributes", ".gitignore",
      ".nojekyll"],
  },
  {
    id: "python",
    label: "Python script",
    icon: "script_file_blue.ico",
    extensions: [".py", ".pyi", ".pyw"],
    names: [],
  },
  {
    id: "notebook",
    label: "Computational notebook",
    icon: "notepad_file_gear.ico",
    extensions: [".ipynb", ".qmd", ".rmd"],
    names: [],
  },
  {
    id: "shell",
    label: "Shell script",
    icon: "console_prompt.ico",
    extensions: [".bash", ".command", ".csh", ".sbatch", ".sh", ".slurm",
      ".zsh"],
    names: [],
  },
  {
    id: "javascript",
    label: "JavaScript",
    icon: "script_file_yellow.ico",
    extensions: [".cjs", ".js", ".jsx", ".mjs", ".ts", ".tsx"],
    names: [],
  },
  {
    id: "workflow",
    label: "Workflow",
    icon: "gears.ico",
    extensions: [".cwl", ".nf", ".smk", ".wdl"],
    names: ["containerfile", "dockerfile", "gnumakefile", "justfile",
      "makefile", "snakefile"],
  },
  {
    id: "source",
    label: "Source code",
    icon: "executable_script.ico",
    extensions: [".awk", ".c", ".cpp", ".dot", ".go", ".gv", ".h", ".java",
      ".jl", ".jq", ".pl", ".r", ".rb", ".rs", ".sql"],
    names: [],
  },
  {
    id: "web",
    label: "Web page",
    icon: "html.ico",
    extensions: [".css", ".htm", ".html"],
    names: [],
  },
  {
    id: "patch",
    label: "Patch",
    icon: "replace_file.ico",
    extensions: [".diff", ".patch"],
    names: [],
  },
  {
    id: "list",
    label: "List",
    icon: "appwizard_list.ico",
    extensions: [".files", ".list", ".lst"],
    names: [],
  },
  {
    id: "text",
    label: "Plain text",
    icon: "notepad_file.ico",
    extensions: [".text", ".txt", ".txt.gz"],
    names: ["authors", "copying", "license", "notice", "readme"],
  },
  {
    id: "markdown",
    label: "Markdown",
    icon: "write_file.ico",
    extensions: [".adoc", ".markdown", ".md", ".rst"],
    names: [],
  },
  {
    id: "document",
    label: "Word document",
    icon: "write_wordpad.ico",
    extensions: [".doc", ".docx", ".odt", ".rtf"],
    names: [],
  },
  {
    id: "pdf",
    label: "PDF document",
    icon: "document.ico",
    extensions: [".pdf"],
    names: [],
  },
  {
    id: "log",
    label: "Log",
    icon: "event_log.ico",
    extensions: [".err", ".log", ".out", ".stderr", ".stdout", ".trace"],
    names: ["stderr", "stdout"],
  },
  {
    id: "run-record",
    label: "Run record",
    icon: "sched_tasks.ico",
    extensions: [".begin", ".ended", ".exit", ".exitcode", ".marker",
      ".pending", ".started"],
    names: [".exitcode", "argv", "command", "cwd", "exit"],
  },
  {
    id: "image",
    label: "Image",
    icon: "imagPNG.ico",
    extensions: [".bmp", ".gif", ".ico", ".jpeg", ".jpg", ".png", ".webp"],
    names: [],
  },
  {
    id: "micrograph",
    label: "Scientific image",
    icon: "kodak_imaging_file.ico",
    extensions: [".czi", ".lif", ".nd2", ".ome.tif", ".ome.tiff", ".tif",
      ".tiff"],
    names: [],
  },
  {
    id: "vector",
    label: "Vector drawing",
    icon: "paint_file.ico",
    extensions: [".ai", ".emf", ".eps", ".svg", ".wmf"],
    names: [],
  },
  {
    id: "font",
    label: "Font",
    icon: "font_tt.ico",
    extensions: [".otf", ".ttf", ".woff", ".woff2"],
    names: [],
  },
  {
    id: "archive",
    label: "Archive",
    icon: "package.ico",
    extensions: [".7z", ".bundle", ".bz2", ".gz", ".rar", ".tar", ".tar.bz2",
      ".tar.gz", ".tar.xz", ".tar.zst", ".tgz", ".xz", ".zip", ".zst"],
    names: [],
  },
  {
    id: "package",
    label: "Software package",
    icon: "installer_file_gear.ico",
    extensions: [".deb", ".dmg", ".egg", ".jar", ".pkg", ".rpm", ".whl"],
    names: [],
  },
  {
    id: "checksum",
    label: "Checksum",
    icon: "certificate_seal.ico",
    extensions: [".md5", ".md5sums", ".sha", ".sha1", ".sha256", ".sha256sums",
      ".sha512"],
    names: ["checksums", "md5sums", "sha1sums", "sha256", "sha256sums",
      "sha512sums"],
  },
  {
    id: "temporary",
    label: "Temporary file",
    icon: "history.ico",
    extensions: [".temp", ".tmp"],
    names: [],
  },
  {
    id: "file",
    label: "File",
    icon: "file_lines.ico",
    extensions: [],
    names: [],
  },
  {
    id: "unknown",
    label: "Unknown",
    icon: "file_question.ico",
    extensions: [],
    names: [],
  },
];
// END TYPE_TABLE

const normalizeExtension = (extension) =>
  "." + String(extension).trim().replace(/^\.+/, "").toLowerCase();

export const FILE_TYPES = Object.freeze(
  TYPE_TABLE.map((row) =>
    Object.freeze({
      id: row.id,
      label: row.label,
      src: ICON_ROOT + row.icon,
      extensions: Object.freeze(row.extensions.map(normalizeExtension)),
      names: Object.freeze(row.names.map((name) => name.trim().toLowerCase())),
    }),
  ),
);

const typeById = new Map(FILE_TYPES.map((type) => [type.id, type]));
const GENERIC_IDS = new Set(["file", "unknown"]);
const typeByKind = new Map();
for (const type of FILE_TYPES) {
  if (GENERIC_IDS.has(type.id)) continue;
  typeByKind.set(type.id, type);
  typeByKind.set(type.label.toLowerCase(), type);
}
const typeByName = new Map();
const suffixes = [];
for (const type of FILE_TYPES) {
  for (const name of type.names) typeByName.set(name, type);
  for (const extension of type.extensions) suffixes.push([extension, type]);
}
suffixes.sort((a, b) => b[0].length - a[0].length);

const result = (type) => ({ id: type.id, label: type.label, src: type.src });
const byId = (id) => result(typeById.get(id));
const lower = (value) => String(value ?? "").trim().toLowerCase();

/**
 * Picks the icon for a Benchling record, folder or file.
 *
 * @param {{name?: string, kind?: string, type?: string}} entry
 * @returns {{id: string, label: string, src: string}}
 */
export function resolveFileIcon({ name = "", kind = "", type = "" } = {}) {
  const lowerKind = lower(kind);
  const lowerType = lower(type);
  if (lowerType === "folder" || lowerKind === "folder") return byId("folder");
  if (typeByKind.has(lowerKind)) return result(typeByKind.get(lowerKind));

  const lowerName = lower(name);
  if (typeByName.has(lowerName)) return result(typeByName.get(lowerName));
  const stem = lowerName.replace(/^\.+/, "");
  for (const [extension, match] of suffixes) {
    const hasBase = stem.length > extension.length;
    if (hasBase && stem.endsWith(extension)) return result(match);
  }

  if (lowerType === "file" || lowerKind === "file") return byId("file");
  return byId("unknown");
}
