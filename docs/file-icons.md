# File icons

Explorer identifies folders and Benchling record kinds first, then exact filenames and the longest known suffix. A note titled `results.csv` keeps the Note icon. A file called `sample.fastq.gz` is classified as sequencing reads. The File types button in Explorer opens the searchable registry and previews its artwork.

The complete map lives in `public/file-icons.js`. It includes annotated sequences, reads, alignments, trace files, microscopy images, datasets, documents, code, notebooks and other working files.

## Inventory and extend

Run from the repository root with Node.js. Inventory reports aggregate filename types. Keep optional name-level output private.

```sh
node tools/icons.mjs inventory /path/to/your/project
node tools/icons.mjs add-extension annotation .gtf.bz2
node tools/icons.mjs add-name workflow Rakefile
node tools/icons.mjs import-icon /path/to/your-icon.png --collection owner-original --as plate-map.ico --origin "Original lab artwork"
node tools/icons.mjs add-type plate-map "Plate map" plate-map.ico --before table
node tools/icons.mjs add-extension plate-map .plate
node tools/icons.mjs check
node tools/icons.mjs sheet /tmp/notebook-icons.html
```

PNG import uses ffmpeg for the 16 and 32 pixel frames. ICO import and the registry commands run with Node. Keep artist and license records in `tools/icon-sources.json`. See the [bundled artwork credits](../public/assets/ATTRIBUTION.md).

To rebuild the shipped set and landscape, run `python3 tools/generate_theme.py` with Pillow installed. The resulting files are distributed with the application, so members do not need Pillow to use the desk.
