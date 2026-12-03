// Reads the DATA array straight out of index.html, so there's one source of truth.
// Shared by the staleness check and the discovery pipeline.

import { readFileSync } from "node:fs";

export function loadData(path = "index.html") {
  const html = readFileSync(path, "utf8");
  const start = html.indexOf("const DATA = [");
  const end = start === -1 ? -1 : html.indexOf("];", start);
  if (start === -1 || end === -1) {
    throw new Error("Could not locate the DATA array in index.html.");
  }
  const arrayText = html.slice(start + "const DATA = ".length, end + 1); // "[ ... ]"
  // The array is a JS object literal (unquoted keys), so evaluate it in a sandboxed function.
  return Function('"use strict"; return (' + arrayText + ");")();
}
