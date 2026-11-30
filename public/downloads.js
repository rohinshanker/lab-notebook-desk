/** Start a file download from the desk window or the standalone page. */
export function downloadBlob(doc, blob, filename) {
  // Embedded WebKit treats a blob link as a frame navigation under frame-src.
  const view = doc.defaultView;
  const owner = view.deskEmbed ? view.parent : view;
  const url = owner.URL.createObjectURL(blob);
  const link = owner.document.createElement("a");
  link.href = url;
  link.download = filename;
  link.hidden = true;
  owner.document.body.append(link);
  link.click();
  link.remove();
  owner.setTimeout(() => owner.URL.revokeObjectURL(url), 10000);
}
