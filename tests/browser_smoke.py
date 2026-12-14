"""Exercise an actual Playwright CLI pull and reader using an intercepted synthetic tenant."""

import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from catalog import Catalog
from desk import Desk, make_handler
from records import store_record
from tools.benchling_session import session_name
from workspace import setup_workspace


def run(*args, cwd, timeout=45):
    result = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    if result.returncode or result.stdout.startswith("### Error"):
        raise RuntimeError(f"{args[0]} failed: {result.stderr or result.stdout}")
    return result.stdout


@contextmanager
def serve(workspace, config):
    catalog = Catalog(workspace / "snapshots", config["project_id"])
    app = Desk(catalog, [], ROOT / "public", project=config["project"],
               local_files=workspace / "files", workspace_id=config["workspace_id"])
    with ThreadingHTTPServer(("127.0.0.1", 0), make_handler(app, {"127.0.0.1"})) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def text(words, header=None, link=None):
    """A note part; `link` = (linked words, record URL path)."""
    part = {"type": "text", "text": words}
    if header:
        part["headerType"] = header
    if link:
        start = words.index(link[0])
        part["formats"] = {"link": [{"start": start, "end": start + len(link[0]),
                                     "data": {"url": "https://desk-smoke.benchling.com" + link[1]}}]}
    return part


def reader_records():
    """Invented records for the reader checks: a diary with dated days and headings, and a long protocol that links to it."""
    diary = {"id": "etr_DemoLog", "name": "Bench diary", "folder": {"api_identifier": "lib_Demo"},
             "editURL": "/member/f/etr_DemoLog-diary/edit", "entryDays": [
                 {"date": "2026-02-01", "title": "Setup", "note": {"noteParts": [
                     text("Plan the week"), text("Harvest", "header_2"), text("Band at 3 kb observed"),
                     text("Method in Assay protocol", link=("Assay protocol", "/member/f/prt_DemoAssay-assay/edit"))]}},
                 {"date": "2026-02-02", "title": "Growth", "note": {"noteParts": [
                     text("Plates", "header_2"), *(text(f"Plate {n} counted") for n in range(1, 30))]}},
                 {"date": "2026-02-03", "note": {"noteParts": [text("Stored at 4 °C"), text("Bench wiped down")]}}]}
    link = "Record results in Bench diary"
    protocol = {"id": "prt_DemoAssay", "name": "Assay protocol", "folder": {"api_identifier": "lib_Demo"},
                "editURL": "/member/f/prt_DemoAssay-assay/edit",
                "steps": [*({"text": f"Mix tube {n}", "level": "STEP"} for n in range(1, 40)),
                          {"text": link, "level": "STEP", "formats": text(link, link=("Bench diary", "/member/f/etr_DemoLog-diary/edit"))["formats"]}]}
    return diary, protocol


def check(workspace):
    config_path = workspace / "desk.json"
    config = setup_workspace(config_path, "Demo workspace", "lib_Demo")
    (workspace / "files" / "Analysis").mkdir()
    (workspace / "files" / "Analysis" / "notebook.ipynb").write_text("{}", encoding="utf-8")
    (workspace / "files" / "plate.csv").write_text("well,od\n", encoding="utf-8")
    record = {"id": "etr_Demo", "name": "Supply inventory", "folder": {"api_identifier": "lib_Demo"},
              "editURL": "/member/f/etr_Demo-inventory/edit", "entryDays": [
                  {"title": "Storage", "note": {"noteParts": [{"type": "text", "text": "Shelf A"}, {"type": "table", "table": {
                      "name": "Mix", "table": [[{"text": "2"}, {"text": ""}, {"text": "=A1*3"}, {"text": "=A1*B1"}, {"text": "=A1+1"}]]}}]}}],
              # Benchling's saved evaluation: a result, an error, and one cell it did not save.
              "noteRuntimeSnapshot": {"evaluationSnapshot": {"Mix": [[
                  {"value": {"type": "NUMBER", "rawValue": 2}}, {"value": {"type": "STRING", "rawValue": ""}},
                  {"value": {"type": "NUMBER", "rawValue": 6}},
                  {"value": {"type": "STRING", "rawValue": "#VALUE!"}, "error": {"type": "Value error"}}, {}]]}}}
    url = "https://desk-smoke.benchling.com/member/f/etr_Demo-inventory/edit"
    cli = ["playwright-cli", "-s=" + session_name(workspace)]
    run(*cli, "open", "about:blank", "--browser=" + os.environ.get("DESK_TEST_BROWSER", "chromium"), cwd=workspace)
    try:
        mock = """async page => {
          await page.route("https://desk-smoke.benchling.com/**", route => {
            const path = new URL(route.request().url()).pathname;
            return path === "/1/api/entries/etr_Demo"
              ? route.fulfill({json: RECORD})
              : route.fulfill({contentType: "text/html", body: "<title>Fixture</title><main>Demo inventory</main>"});
          });
          await page.goto(RECORD_URL);
          return "ready";
        }""".replace("RECORD_URL", json.dumps(url)).replace("json: RECORD", "json: " + json.dumps(record))
        run(*cli, "--raw", "run-code", mock, cwd=workspace)
        verify = [sys.executable, str(ROOT / "tools/benchling_session.py"), "check"]
        run(*verify, url, cwd=workspace)
        denied = subprocess.run(verify + [url.replace("etr_Demo", "etr_Unknown")], cwd=workspace,
                                capture_output=True, text=True, timeout=45)
        if denied.returncode == 0:
            raise RuntimeError("A public HTML page incorrectly confirmed access to a missing record")
        pull = [sys.executable, str(ROOT / "desk.py"), "--config", str(config_path), "pull", url]
        for expected in ("saved", "unchanged"):
            if not run(*pull, cwd=workspace).startswith(expected + " etr_Demo"):
                raise RuntimeError("Expected import status " + expected)
        with serve(workspace, config) as local:
            script = """async page => {
              for (const width of [375,768,1280,1440]) {
                await page.setViewportSize({width, height: 860});
                await page.goto(BASE + "/#doc/etr_Demo");
                await page.getByRole("tab", {name:"Explorer"}).waitFor();
                const frame = page.frameLocator("iframe[src*=reader]");
                await frame.getByText("Shelf A", {exact:true}).first().waitFor();
                // Every open document shows Linked Entries, this note included; the drawer hides it at 375.
                const linked = await frame.locator("#linked").evaluate(n => [n.hidden, n.querySelector("#linked-toggle").textContent]);
                if (JSON.stringify(linked) !== JSON.stringify([false, "Linked Entries (0)"]))
                  throw Error("Linked Entries on a note at width " + width + ": " + JSON.stringify(linked));
                const formulas = await frame.locator(".doc-table .cell--formula").evaluateAll(cells => cells.map(c =>
                  [c.innerText, c.title, getComputedStyle(c).cursor, getComputedStyle(c).backgroundColor === "rgb(255, 228, 228)"]));
                if (JSON.stringify(formulas) !== JSON.stringify(
                  [["6", "=A1*3", "help", false], ["#VALUE!", "=A1*B1", "help", true], ["3", "=A1+1", "help", false]]))
                  throw Error("Formula cells at width " + width + ": " + JSON.stringify(formulas));
                await page.evaluate(() => document.fonts.ready);
                const geometry = () => page.locator(".desk-tab, #desk-new").evaluateAll(nodes =>
                  nodes.map(n => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]));
                const before = await geometry();
                await page.getByRole("tab", {name:"Explorer", exact:true}).click();
                if (JSON.stringify(before) !== JSON.stringify(await geometry()))
                  throw Error("Switching tabs changed their layout at width " + width);
                if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
                  throw Error("Desk overflows the viewport");
                // The strip never scrolls or clips a tab; tabs that do not fit wait in the overflow list.
                if (await page.evaluate(() => {
                  const strip = document.getElementById("desk-tabs"), right = strip.getBoundingClientRect().right;
                  return strip.scrollWidth > strip.clientWidth ||
                    [...strip.querySelectorAll(".desk-tab:not([hidden])")].some(tab => tab.getBoundingClientRect().right > right + 0.5);
                }))
                  throw Error("The tab strip clips a tab at width " + width);
              }
              await page.goto(BASE + "/file-types.html");
              await page.locator("img").last().waitFor({state:"attached"});
              await page.waitForFunction(() => {
                const images = Array.from(document.images);
                return images.length >= 51 && images.every(i => i.complete && i.naturalWidth > 0);
              });
              return "ok";
            }""".replace("BASE", json.dumps(local))
            output = run(*cli, "--raw", "run-code", script, cwd=workspace)
            if output.strip().strip('"') != "ok":
                raise RuntimeError("Browser checks did not finish: " + output)
            # The Figure Creator and Explorer checks run in parts, each well within the time limit.
            figure_test = (ROOT / "tests/figure-browser.js").read_text(encoding="utf-8")
            for part in (1280, 375, "startup", "editing"):
                script = f"page => ({figure_test})(page, {json.dumps(local)}, {json.dumps(str(workspace))}, {json.dumps(part)})"
                if run(*cli, "--raw", "run-code", script, cwd=workspace, timeout=110).strip().strip('"') != "ok":
                    raise RuntimeError(f"Figure Creator checks did not finish: {part}")
            # The desk shell and tab overflow checks run in parts too.
            shell_test = (ROOT / "tests/shell-browser.js").read_text(encoding="utf-8")
            for sizes in ([[375, 812], [768, 1024]], [[1280, 800], [1440, 900]]):
                script = f"page => ({shell_test})(page, {json.dumps(local)}, {json.dumps(sizes)})"
                if run(*cli, "--raw", "run-code", script, cwd=workspace, timeout=110).strip().strip('"') != "ok":
                    raise RuntimeError(f"Desk shell checks did not finish at {sizes}")
            explorer_test = (ROOT / "tests/explorer-browser.js").read_text(encoding="utf-8")
            for part in ("navigation", "tree", "links", "focus"):
                script = f"page => ({explorer_test})(page, {json.dumps(local)}, {json.dumps(part)})"
                if run(*cli, "--raw", "run-code", script, cwd=workspace, timeout=110).strip().strip('"') != "ok":
                    raise RuntimeError(f"Explorer checks did not finish: {part}")
            overflow_test = (ROOT / "tests/tab-overflow-browser.js").read_text(encoding="utf-8")
            for part in ([[375, 812, True], [768, 1024, False]], [[759, 900, False], [760, 900, False]],
                         [[761, 900, False], [1280, 800, False], [1440, 900, False]], "presses"):
                script = f"page => ({overflow_test})(page, {json.dumps(local)}, {json.dumps(part)})"
                if run(*cli, "--raw", "run-code", script, cwd=workspace, timeout=110).strip().strip('"') != "ok":
                    raise RuntimeError(f"Tab overflow checks did not finish: {part}")
            reorder_test = (ROOT / "tests/tab-reorder-browser.js").read_text(encoding="utf-8")
            for part in ("mouse", "keys", "touch"):
                script = f"page => ({reorder_test})(page, {json.dumps(local)}, {json.dumps(part)})"
                if run(*cli, "--raw", "run-code", script, cwd=workspace, timeout=110).strip().strip('"') != "ok":
                    raise RuntimeError(f"Tab reorder checks did not finish: {part}")
            # The reader checks add records, so they run last; the catalog rescans after its two-second recheck.
            for record in reader_records():
                store_record(workspace / "snapshots", config["project_id"], record)
            time.sleep(2.1)
            reader_test = (ROOT / "tests/reader-browser.js").read_text(encoding="utf-8")
            for part in ("calculator", "solution", "back", "outline", "search", "protocols", "linked"):
                script = f"page => ({reader_test})(page, {json.dumps(local)}, {json.dumps(part)})"
                if run(*cli, "--raw", "run-code", script, cwd=workspace, timeout=110).strip().strip('"') != "ok":
                    raise RuntimeError(f"Reader checks did not finish: {part}")
            for width in (1280, 375):
                png = (workspace / f"download-{width}.png").read_bytes()
                if png[:16] != b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" or min(struct.unpack(">II", png[16:24])) < 400:
                    raise RuntimeError(f"Invalid figure PNG at viewport {width}")
    finally:
        run(*cli, "close", cwd=workspace)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as scratch:
        check(Path(scratch))
    print("Synthetic authenticated pull, idempotent refresh, reader at four widths and icon gallery passed. Figure Creator passed desktop and phone PNG export checks. Desk shell checks passed at four widths. Tab overflow checks passed at seven widths. Tab reorder checks passed by mouse, keyboard and touch. Reader checks passed for the calculator, Make solution, Back, Outline, search, Protocols and the Linked Entries cap.")
