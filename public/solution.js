/** Concentration scales are exponents relative to g/L or mol/L. */
export const MASS_CONCENTRATION = {"ng/µL": -3, "µg/mL": -3, "mg/mL": 0, "µg/µL": 0, "mg/L": -3, "g/L": 0};
export const MOLAR_CONCENTRATION = {nM: -9, "µM": -6, mM: -3, M: 0};

function field(id, label, value, unitLabel) {
  const unit = unitLabel
    ? `<select id="${id}-unit" aria-label="${unitLabel}"></select>`
    : "";
  return `<div class="solution-field"><label for="${id}">${label}</label><div class="pair">
    <input id="${id}" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" value="${value}" aria-describedby="${id}-hint">
    ${unit}</div><span class="calc-hint" id="${id}-hint" aria-hidden="true" hidden></span></div>`;
}

export const SOLUTION_HTML = `<section class="calc-panel solution-panel" role="tabpanel" id="calc-solutions" aria-labelledby="calc-tab-solutions">
<fieldset class="starting-material"><legend>Starting material</legend><div class="material-choices">
  <label><input type="radio" name="material" value="dry" checked>Dry solute</label>
  <label><input type="radio" name="material" value="stock">Existing solution</label>
</div></fieldset>
<div id="dry-fields">${field("solute", "Solute amount", 4, "Solute amount unit")}</div>
<div id="stock-fields" class="solution-row" hidden>
  ${field("starting", "Starting concentration", 100, "Starting concentration unit")}
  ${field("starting-volume", "Starting volume", 40, "Starting volume unit")}
</div>
${field("target", "Target concentration", 50, "Target concentration unit")}
<div id="mw-row" hidden>${field("mw", "Solute molecular weight (g/mol)", "")}</div>
<div id="mix-option" hidden>
  <label class="mix-check"><input id="mix" type="checkbox">Added liquid contains the same solute</label>
  <div id="mix-row" hidden>${field("added", "Concentration of added liquid", 10, "Added liquid concentration unit")}</div>
</div>
<div class="solution-answer">
  <div aria-live="polite" aria-atomic="true"><p id="solution-label"></p><output id="solution-result"></output><p id="solution-detail"></p></div>
  <details id="solution-steps"><summary>Show calculation</summary><p id="solution-formula"></p></details>
</div></section>`;

/** Binds the same static controls in the live reader and a standalone HTML file. */
export function bindSolution(doc, calculate) {
  const byId = (id) => doc.getElementById(id);
  const panel = byId("calc-solutions");
  const dry = panel.querySelector('input[value="dry"]');
  const units = (id, choices, fallback) => {
    const select = byId(id + "-unit");
    const selected = choices.includes(select.value) ? select.value : fallback;
    select.replaceChildren(...choices.map((unit) => new Option(unit, unit)));
    select.value = selected;
  };
  const mass = Object.keys(MASS_CONCENTRATION);
  const molar = Object.keys(MOLAR_CONCENTRATION);
  const all = [...mass, ...molar];
  units("solute", ["ng", "µg", "mg", "g", "nmol", "µmol", "mmol", "mol"], "µg");
  units("starting-volume", ["µL", "mL", "L"], "µL");
  units("starting", all, mass[0]);

  function syncUnits() {
    const start = byId("starting-unit").value;
    const family = molar.includes(start) ? molar : mass;
    units("target", dry.checked ? all : family, start);
    units("added", family, start);
  }
  function update() {
    const val = (id) => byId(id).value;
    const crossFamily = val("solute-unit").endsWith("mol") !== molar.includes(val("target-unit"));
    byId("dry-fields").hidden = !dry.checked;
    byId("stock-fields").hidden = dry.checked;
    byId("mw-row").hidden = !dry.checked || !crossFamily;
    byId("mix-option").hidden = dry.checked;
    byId("mix-row").hidden = !byId("mix").checked;
    const result = calculate({
      dry: dry.checked, solute: val("solute"), soluteUnit: val("solute-unit"), mw: val("mw"),
      target: val("target"), targetUnit: val("target-unit"), volume: val("starting-volume"),
      volumeUnit: val("starting-volume-unit"), start: val("starting"), startUnit: val("starting-unit"),
      mix: byId("mix").checked, added: val("added"), addedUnit: val("added-unit"),
    });
    byId("solution-label").textContent = result.problem ? "Check inputs" : dry.checked ? "Final volume" : "Liquid to add";
    byId("solution-result").textContent = result.problem || result.volume;
    byId("solution-result").classList.toggle("invalid", !!result.problem);
    byId("solution-detail").textContent = result.detail || "";
    byId("solution-steps").hidden = !!result.problem;
    byId("solution-formula").textContent = (result.formula || []).join("\n");
  }
  syncUnits();
  update();
  panel.addEventListener("input", (event) => {
    if (event.target.name === "material" || event.target.id === "starting-unit") syncUnits();
    update();
  });
}
