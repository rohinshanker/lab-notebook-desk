// In-place calculator for saved spreadsheet-style tables.
//
// mountSheet(root, rawGrid) adds a "Use calculator" button to `root` that opens
// an editor showing the whole table. Numeric constants become editable inputs,
// formula cells recompute as you type, and Reset restores the saved values.
// Edits live only in the page; the saved table is never changed.
//
// rawGrid is a rectangular array of rows of literal cell strings; a cell that
// starts with "=" is a formula. Supported: A1 references (case-insensitive,
// optional $), + - * /, unary minus, parentheses, numbers, "quoted" strings,
// SUM(values and ranges, endpoints in any order) and CONCATENATE. A blank cell
// counts as 0 in SUM and on its own, and as "" in CONCATENATE. Under an
// arithmetic operator it is an error, as in Benchling. Anything else, circular
// references, division by zero, text used as a number and invalid typed
// numbers show an error code instead of a value.
//
// All code lives in createSheetKit(), which uses nothing from module scope, so
// offlineSheetScript() can ship the same source in a standalone saved page.

function createSheetKit() {
  "use strict";

  const BLANK = Object.freeze({ blank: true });
  const NUMBER_TEXT = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
  // Error codes: #DIV/0! division by zero, #VALUE! text or a blank cell used
  // as a number or a misplaced range, #REF! reference outside the table,
  // #CYCLE! circular reference, #NAME? unsupported syntax or function, #ERROR!
  // formula that ends early, #NUM! invalid typed number or non-finite result.
  // `root` names the originating problem ("B10: …") so dependents can be
  // grouped by cause; it is filled in where the problem first appears.
  class SheetError extends Error {
    constructor(code, message, { dependent = false, root = "" } = {}) {
      super(message);
      this.code = code;
      this.dependent = dependent;
      this.root = root;
    }
  }

  // ------------------------------------------------------------ references

  function columnName(index) {
    let n = index + 1;
    let name = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      name = String.fromCharCode(65 + rem) + name;
      n = Math.floor((n - 1) / 26);
    }
    return name;
  }

  function cellName(row, col) {
    return columnName(col) + (row + 1);
  }

  /** "$b$10" -> {row: 9, col: 1}; null when not a reference. */
  function parseRef(text) {
    const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(String(text).trim());
    if (!m || Number(m[2]) < 1) return null;
    let col = 0;
    for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
    return { row: Number(m[2]) - 1, col: col - 1 };
  }

  // ------------------------------------------------------------ numbers

  /**
   * Display text for a number: exact integers stay exact; other values drop
   * float noise (at most 10 decimal places, 15 significant digits).
   */
  function formatNumber(n) {
    if (!Number.isFinite(n)) return "";
    if (Math.abs(n) >= 1e21 || Number.isInteger(n)) return String(Object.is(n, -0) ? 0 : n);
    const v = Number(Number(n.toFixed(10)).toPrecision(15));
    return String(Object.is(v, -0) ? 0 : v);
  }

  /** Saved number text -> number; null when it is not a plain number. */
  function parseNumber(text) {
    const s = String(text ?? "").trim();
    return NUMBER_TEXT.test(s) ? Number(s) : null;
  }

  /**
   * Typed input -> {value} or {error}. Also accepts a decimal comma when it
   * cannot be a thousands separator ("12,5", "0,750"; not "1,500").
   */
  function parseTyped(text) {
    const s = String(text ?? "").trim();
    if (s === "") return { error: "is empty; enter a number" };
    const plain = parseNumber(s);
    if (plain !== null) return { value: plain };
    const m = /^([-+]?)(\d*),(\d+)$/.exec(s);
    if (m && (m[3].length !== 3 || /^0?$/.test(m[2]))) return { value: Number(`${m[1]}${m[2] || "0"}.${m[3]}`) };
    if (m) return { error: `“${s}” is ambiguous; use a decimal point, e.g. 1.5` };
    return { error: `“${s}” is not a number; use digits and a decimal point, e.g. 1.5` };
  }

  // ------------------------------------------------------------ parsing

  function tokenize(src) {
    const tokens = [];
    let i = 0;
    const rules = [
      ["space", /^\s+/],
      ["num", /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/],
      ["str", /^"((?:[^"]|"")*)"/],
      ["ref", /^\$?[A-Za-z]{1,3}\$?\d+(?![A-Za-z0-9_.(])/],
      ["name", /^[A-Za-z_][A-Za-z0-9_.]*/],
      ["op", /^[-+*/(),:]/],
    ];
    outer: while (i < src.length) {
      const rest = src.slice(i);
      for (const [type, re] of rules) {
        const m = re.exec(rest);
        if (!m) continue;
        if (type === "num") tokens.push({ type, value: Number(m[0]) });
        else if (type === "str") tokens.push({ type, value: m[1].replace(/""/g, '"') });
        else if (type !== "space") tokens.push({ type, value: m[0] });
        i += m[0].length;
        continue outer;
      }
      if (src[i] === '"') throw new SheetError("#ERROR!", "Formula ends early");
      throw new SheetError("#NAME?", `Unsupported character “${src[i]}”`);
    }
    return tokens;
  }

  /** "=B3*$B$10" -> AST. Throws SheetError for anything unsupported. */
  function parseFormula(formula) {
    const tokens = tokenize(String(formula).replace(/^=/, ""));
    let pos = 0;
    const peek = () => tokens[pos];
    const isOp = (v) => peek()?.type === "op" && peek().value === v;
    const next = () => {
      if (pos >= tokens.length) throw new SheetError("#ERROR!", "Formula ends early");
      return tokens[pos++];
    };
    const expect = (v) => {
      const tok = next();
      if (tok.type !== "op" || tok.value !== v) throw new SheetError("#NAME?", `Expected “${v}”`);
    };

    function refNode(text) {
      const ref = parseRef(text);
      if (!ref) throw new SheetError("#REF!", `${text} is not a cell`);
      return { t: "ref", ...ref };
    }

    function expr() {
      let node = term();
      while (isOp("+") || isOp("-")) node = { t: "bin", op: tokens[pos++].value, a: node, b: term() };
      return node;
    }
    function term() {
      let node = unary();
      while (isOp("*") || isOp("/")) node = { t: "bin", op: tokens[pos++].value, a: node, b: unary() };
      return node;
    }
    function unary() {
      if (isOp("-")) { pos++; return { t: "neg", x: unary() }; }
      if (isOp("+")) { pos++; return { t: "pos", x: unary() }; }
      return primary();
    }
    function primary() {
      const tok = next();
      if (tok.type === "num") return { t: "num", v: tok.value };
      if (tok.type === "str") return { t: "str", v: tok.value };
      if (tok.type === "ref") {
        const a = refNode(tok.value);
        if (!isOp(":")) return a;
        pos++;
        const end = next();
        if (end.type !== "ref") throw new SheetError("#NAME?", "A range needs two cell references");
        return { t: "range", a, b: refNode(end.value) };
      }
      if (tok.type === "name") {
        const name = tok.value.toUpperCase();
        if (!isOp("(")) throw new SheetError("#NAME?", `Unknown name ${tok.value}`);
        if (name !== "SUM" && name !== "CONCATENATE") throw new SheetError("#NAME?", `Function ${name} is not supported`);
        pos++;
        const args = [];
        if (!isOp(")")) {
          args.push(expr());
          while (isOp(",")) { pos++; args.push(expr()); }
        }
        expect(")");
        return { t: "call", name, args };
      }
      if (tok.value === "(") {
        const inner = expr();
        expect(")");
        return inner;
      }
      throw new SheetError("#NAME?", `Unexpected “${tok.value}”`);
    }

    const ast = expr();
    if (pos < tokens.length) throw new SheetError("#NAME?", `Unexpected “${tokens[pos].value}”`);
    return ast;
  }

  // ------------------------------------------------------------ evaluation

  function isRectangularGrid(grid) {
    return Array.isArray(grid) && grid.length > 0 && grid.every((row) =>
      Array.isArray(row) && row.length === grid[0].length && row.length > 0 && row.every((c) => typeof c === "string"));
  }

  function isFormula(text) {
    return typeof text === "string" && text.startsWith("=") && text.length > 1;
  }

  function hasFormulas(grid) {
    return isRectangularGrid(grid) && grid.some((row) => row.some(isFormula));
  }

  /** "formula" | "number" | "blank" | "text" for a saved cell string. */
  function cellKind(text) {
    if (isFormula(text)) return "formula";
    if (String(text).trim() === "") return "blank";
    return parseNumber(text) === null ? "text" : "number";
  }

  /**
   * Evaluates every cell. `overrides` maps cell names ("B3") to typed text for
   * numeric constants. Returns rows of {kind, type, value, display, code?,
   * message?, root?} where type is "number" | "string" | "blank" | "error"
   * and `root` describes the originating problem shared by its dependents.
   */
  function evaluateGrid(grid, overrides = {}) {
    const rows = grid.length;
    const cols = grid[0].length;
    const memo = new Map();
    const visiting = new Set();

    function cellValue(row, col) {
      if (row < 0 || col < 0 || row >= rows || col >= cols) {
        throw new SheetError("#REF!", `${cellName(row, col)} is outside the table`);
      }
      const name = cellName(row, col);
      const text = grid[row][col];
      const kind = cellKind(text);
      if (kind === "blank") return BLANK;
      if (kind === "text") return text;
      if (kind === "number") {
        const typed = Object.hasOwn(overrides, name) ? overrides[name] : text;
        const parsed = Object.hasOwn(overrides, name) ? parseTyped(typed) : { value: parseNumber(typed) };
        if (parsed.error) {
          const message = `${name} ${parsed.error}`;
          throw new SheetError("#NUM!", message, { root: message });
        }
        return parsed.value;
      }
      if (memo.has(name)) {
        const done = memo.get(name);
        if (done instanceof SheetError) throw done;
        return done;
      }
      if (visiting.has(name)) throw new SheetError("#CYCLE!", `Circular reference through ${name}`);
      visiting.add(name);
      let result;
      try {
        const v = evalNode(parseFormula(text));
        result = v === BLANK ? 0 : v;
        if (typeof result === "number" && !Number.isFinite(result)) throw new SheetError("#NUM!", "Result is too large");
      } catch (e) {
        if (!e.root) e.root = `${name}: ${e.message}`;
        result = e;
      }
      visiting.delete(name);
      memo.set(name, result);
      if (result instanceof SheetError) throw result;
      return result;
    }

    function refValue(node) {
      try {
        return cellValue(node.row, node.col);
      } catch (e) {
        if (e.dependent || e.code === "#REF!" || e.code === "#CYCLE!") throw e;
        throw new SheetError(e.code, `Depends on ${cellName(node.row, node.col)}: ${e.message}`, { dependent: true, root: e.root });
      }
    }

    function asNumber(v, what, blankIsZero = false) {
      if (typeof v === "number") return v;
      if (v === BLANK && blankIsZero) return 0;
      throw new SheetError("#VALUE!", `${what} is ${v === BLANK ? "blank" : "text"}, not a number`);
    }

    function rangeValues(node) {
      const r1 = Math.min(node.a.row, node.b.row);
      const r2 = Math.max(node.a.row, node.b.row);
      const c1 = Math.min(node.a.col, node.b.col);
      const c2 = Math.max(node.a.col, node.b.col);
      const out = [];
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) out.push([cellName(r, c), refValue({ row: r, col: c })]);
      }
      return out;
    }

    function evalNode(node) {
      switch (node.t) {
        case "num":
        case "str":
          return node.v;
        case "ref":
          return refValue(node);
        case "range":
          throw new SheetError("#VALUE!", "A range can only be used inside SUM");
        case "pos":
          return asNumber(evalNode(node.x), describe(node.x));
        case "neg":
          return -asNumber(evalNode(node.x), describe(node.x));
        case "bin": {
          const a = asNumber(evalNode(node.a), describe(node.a));
          const b = asNumber(evalNode(node.b), describe(node.b));
          if (node.op === "+") return a + b;
          if (node.op === "-") return a - b;
          if (node.op === "*") return a * b;
          if (b === 0) throw new SheetError("#DIV/0!", "Division by zero");
          return a / b;
        }
        default:
          return evalCall(node);
      }
    }

    function evalCall(node) {
      if (node.name === "SUM") {
        let total = 0;
        for (const arg of node.args) {
          if (arg.t === "range") {
            for (const [name, v] of rangeValues(arg)) total += asNumber(v, name, true);
          } else {
            total += asNumber(evalNode(arg), describe(arg), true);
          }
        }
        return total;
      }
      return node.args.map((arg) => {
        const v = evalNode(arg);
        if (v === BLANK) return "";
        return typeof v === "number" ? formatNumber(v) : v;
      }).join("");
    }

    function describe(node) {
      return node.t === "ref" ? cellName(node.row, node.col) : node.t === "str" ? `“${node.v}”` : "A value";
    }

    return grid.map((row, r) => row.map((text, c) => {
      const kind = cellKind(text);
      try {
        const v = cellValue(r, c);
        if (v === BLANK) return { kind, type: "blank", value: null, display: "" };
        if (typeof v === "number") return { kind, type: "number", value: v, display: kind === "formula" ? formatNumber(v) : text };
        return { kind, type: "string", value: v, display: v };
      } catch (e) {
        return { kind, type: "error", value: null, display: e.code, code: e.code, message: e.message, root: e.root || e.message };
      }
    }));
  }

  // ------------------------------------------------------------ DOM

  let mounted = 0;

  function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /**
   * Mounts the calculator in `root`. Returns false, leaving `root` untouched,
   * when the grid is not rectangular strings or has no formulas.
   */
  function mountSheet(root, rawGrid) {
    if (!root || root.dataset.sheetMounted || !hasFormulas(rawGrid)) return false;
    const grid = rawGrid.map((row) => row.slice());
    const doc = root.ownerDocument;
    const id = `sheet-editor-${++mounted}-${Math.random().toString(36).slice(2, 8)}`;
    const overrides = {};
    const inputs = [];
    const outputs = [];

    const wrap = el(doc, "div", "sheet");
    const toggle = el(doc, "button", "sheet-toggle", "Use calculator");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", id);

    const editor = el(doc, "div", "sheet-editor");
    editor.id = id;
    editor.hidden = true;
    const note = el(doc, "p", "sheet-note", "Calculator edits are temporary. Reset restores the saved values.");

    const scroll = el(doc, "div", "sheet-scroll");
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", "Calculator table");
    scroll.tabIndex = 0;
    const table = el(doc, "table", "sheet-table");
    const head = el(doc, "tr");
    head.append(el(doc, "th", "sheet-corner"));
    grid[0].forEach((_, c) => {
      const th = el(doc, "th", "sheet-col", columnName(c));
      th.scope = "col";
      head.append(th);
    });
    const thead = el(doc, "thead");
    thead.append(head);
    const tbody = el(doc, "tbody");
    grid.forEach((row, r) => {
      const tr = el(doc, "tr");
      const th = el(doc, "th", "sheet-row", String(r + 1));
      th.scope = "row";
      tr.append(th);
      row.forEach((text, c) => {
        const name = cellName(r, c);
        const kind = cellKind(text);
        const td = el(doc, "td", `sheet-cell sheet-${kind}`);
        if (kind === "number") {
          const input = el(doc, "input", "sheet-input");
          input.type = "text";
          input.inputMode = "decimal";
          input.autocomplete = "off";
          input.spellcheck = false;
          input.value = text;
          input.dataset.cell = name;
          input.dataset.saved = text;
          input.setAttribute("aria-label", `${name}, saved value ${text.trim()}`);
          inputs.push(input);
          td.append(input);
        } else if (kind === "formula") {
          const out = el(doc, "output", "sheet-result");
          out.dataset.cell = name;
          out.title = text;
          outputs.push(out);
          td.append(out);
        } else {
          td.textContent = text;
        }
        tr.append(td);
      });
      tbody.append(tr);
    });
    table.append(thead, tbody);
    scroll.append(table);

    const actions = el(doc, "div", "sheet-actions");
    const reset = el(doc, "button", "sheet-reset", "Reset to saved values");
    reset.type = "button";
    const changed = el(doc, "span", "sheet-changed");
    changed.setAttribute("role", "status");
    actions.append(reset, changed);
    const signNote = el(doc, "p", "sheet-sign-note");
    signNote.setAttribute("role", "status");
    const problems = el(doc, "ul", "sheet-problems");
    problems.setAttribute("aria-label", "Cells that cannot be calculated");

    editor.append(note, scroll, actions, signNote, problems);
    wrap.append(toggle, editor);

    function recompute() {
      const results = evaluateGrid(grid, overrides);
      // One entry per root cause, listing the outputs it makes unavailable.
      const groups = new Map();
      const group = (root, code) => {
        const key = `${code} ${root}`;
        if (!groups.has(key)) groups.set(key, { root, code, cells: [] });
        return groups.get(key);
      };
      let edits = 0;
      for (const input of inputs) {
        const name = input.dataset.cell;
        const parsed = parseTyped(input.value);
        const edited = input.value !== input.dataset.saved;
        edits += edited ? 1 : 0;
        input.classList.toggle("sheet-edited", edited);
        if (parsed.error) {
          input.setAttribute("aria-invalid", "true");
          group(`${name} ${parsed.error}`, "#NUM!");
        } else {
          input.removeAttribute("aria-invalid");
        }
      }
      const negatives = [];
      for (const out of outputs) {
        const name = out.dataset.cell;
        const { row, col } = parseRef(name);
        const res = results[row][col];
        const negative = res.type === "number" && Number(res.display) < 0;
        out.textContent = res.display;
        out.classList.toggle("sheet-error", res.type === "error");
        out.classList.toggle("sheet-negative", negative);
        if (negative) negatives.push(name);
        if (res.type === "error") {
          out.setAttribute("aria-description", res.message);
          group(res.root, res.code).cells.push(name);
        } else {
          out.removeAttribute("aria-description");
        }
      }
      changed.textContent = edits ? `${edits} temporary ${edits === 1 ? "edit" : "edits"}` : "Showing saved values";
      reset.disabled = edits === 0;
      problems.replaceChildren(...[...groups.values()].map((g) => el(doc, "li", "",
        `${g.root} (${g.code}).${g.cells.length ? ` Unavailable: ${g.cells.join(", ")}.` : ""}`)));
      problems.hidden = groups.size === 0;
      signNote.textContent = negatives.length ? `Negative calculated values: ${negatives.join(", ")}.` : "";
      signNote.hidden = negatives.length === 0;
    }

    toggle.addEventListener("click", () => {
      const open = editor.hidden;
      editor.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.textContent = open ? "Close calculator" : "Use calculator";
    });
    editor.addEventListener("input", (e) => {
      const name = e.target.dataset?.cell;
      if (!name || e.target.tagName !== "INPUT") return;
      overrides[name] = e.target.value;
      recompute();
    });
    reset.addEventListener("click", () => {
      for (const input of inputs) input.value = input.dataset.saved;
      for (const key of Object.keys(overrides)) delete overrides[key];
      recompute();
    });

    recompute();
    root.dataset.sheetMounted = "true";
    root.append(wrap);
    return true;
  }

  /** Mounts every element carrying data-sheet-grid (JSON) under `scope`. */
  function mountAll(scope) {
    let count = 0;
    for (const node of scope.querySelectorAll("[data-sheet-grid]")) {
      let grid = null;
      try {
        grid = JSON.parse(node.getAttribute("data-sheet-grid"));
      } catch {
        grid = null;
      }
      if (mountSheet(node, grid)) count++;
    }
    return count;
  }

  return {
    SheetError, columnName, cellName, parseRef, formatNumber, parseNumber, parseTyped,
    tokenize, parseFormula, isRectangularGrid, hasFormulas, cellKind, evaluateGrid,
    mountSheet, mountAll,
  };
}

const kit = createSheetKit();

export const {
  columnName, cellName, parseRef, formatNumber, parseNumber, parseTyped, parseFormula,
  isRectangularGrid, hasFormulas, cellKind, evaluateGrid, mountSheet, mountAll,
} = kit;

/** Escapes JSON for a double- or single-quoted data-sheet-grid attribute. */
export function sheetGridAttribute(grid) {
  return JSON.stringify(grid).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/**
 * Standalone script source for saved pages: mounts every [data-sheet-grid]
 * element once the document is parsed. Uses no imports, globals or eval.
 */
export function offlineSheetScript() {
  return [
    "(function () {",
    `  var kit = (${createSheetKit.toString()})();`,
    "  var run = function () { kit.mountAll(document); };",
    "  if (document.readyState === \"loading\") document.addEventListener(\"DOMContentLoaded\", run);",
    "  else run();",
    "})();",
  ].join("\n");
}
