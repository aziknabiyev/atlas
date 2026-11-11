"""Builds the single self-contained page from source parts."""
import re, json, pathlib
root = pathlib.Path(__file__).parent
grid = (root / "vendor/bootstrap-grid.min.css").read_text()
grid = re.sub(r"/\*#\s*sourceMappingURL=.*?\*/", "", grid)
data = (root / "data/atlas-data.json").read_text()
json.loads(data)  # fail fast on invalid data
data = data.replace("</", "<\\/")  # keep </script> out of the JSON block
page = (root / "src/index.template.html").read_text()
for marker, value in {
    "/*BOOTSTRAP_GRID*/": grid,
    "/*APP_STYLES*/": (root / "src/styles.css").read_text(),
    "/*ATLAS_DATA*/": data,
    "/*APP_SCRIPT*/": (root / "src/app.js").read_text(),
}.items():
    assert page.count(marker) == 1, marker
    page = page.replace(marker, value)
out = root / "dist/index.html"
out.parent.mkdir(exist_ok=True)
out.write_text(page)
print(out, len(page.encode()) // 1024, "KB")
