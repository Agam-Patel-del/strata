// @ts-check

/**
 * The file rail as a nested tree, like an editor's explorer: folders first,
 * then files, each sorted by name; a folder whose only child is one folder is
 * shown as one row (`src/app/routes`), so deep paths do not waste indentation.
 *
 * The tree is built from the files loaded so far (the rail pages them), so a
 * folder's count is the number of loaded files below it.
 */

/**
 * @typedef {{ path: string, symbolCount: number }} TreeFile
 * @typedef {{
 *   name: string,
 *   path: string,
 *   dirs: Map<string, TreeDir>,
 *   files: Array<TreeFile & { name: string }>,
 *   fileCount: number,
 * }} TreeDir
 * @typedef {{
 *   type: "dir",
 *   path: string,
 *   name: string,
 *   depth: number,
 *   open: boolean,
 *   fileCount: number,
 *   parent: string|null,
 * } | {
 *   type: "file",
 *   path: string,
 *   name: string,
 *   depth: number,
 *   symbolCount: number,
 *   parent: string|null,
 * }} TreeRow
 */

/**
 * @param {string} name
 * @param {string} path
 * @returns {TreeDir}
 */
function newDir(name, path) {
  return { name, path, dirs: new Map(), files: [], fileCount: 0 };
}

/**
 * Builds the folder tree of `files`. Paths use `/`; empty segments are ignored.
 * @param {TreeFile[]} files
 * @returns {TreeDir} the root (path "")
 */
export function buildFileTree(files) {
  const root = newDir("", "");
  const seen = new Set();
  for (const file of files) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    const parts = file.path.split("/").filter(Boolean);
    if (parts.length === 0) continue;
    let dir = root;
    dir.fileCount++;
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join("/");
      let next = dir.dirs.get(parts[i]);
      if (!next) {
        next = newDir(parts[i], path);
        dir.dirs.set(parts[i], next);
      }
      dir = next;
      dir.fileCount++;
    }
    dir.files.push({ ...file, name: parts[parts.length - 1] });
  }
  return root;
}

const byName = (
  /** @type {{name: string}} */ a,
  /** @type {{name: string}} */ b,
) =>
  a.name.localeCompare(b.name, undefined, {
    numeric: true,
    sensitivity: "base",
  });

/**
 * Flattens the tree into the rows on screen. A folder's children appear only
 * when it is open (its path is in `expanded`, or `openAll`).
 * @param {TreeDir} root
 * @param {{ has: (path: string) => boolean }} expanded
 * @param {boolean} [openAll] show every folder open (while filtering)
 * @returns {TreeRow[]}
 */
export function flattenFileTree(root, expanded, openAll = false) {
  /** @type {TreeRow[]} */
  const rows = [];
  /**
   * @param {TreeDir} dir
   * @param {number} depth
   * @param {string|null} parent
   */
  const walk = (dir, depth, parent) => {
    for (const child of [...dir.dirs.values()].sort(byName)) {
      // Compact a chain of single-folder folders into one row.
      let node = child;
      let name = child.name;
      while (node.files.length === 0 && node.dirs.size === 1) {
        node = /** @type {TreeDir} */ (node.dirs.values().next().value);
        name += `/${node.name}`;
      }
      const open = openAll || expanded.has(node.path);
      rows.push({
        type: "dir",
        path: node.path,
        name,
        depth,
        open,
        fileCount: node.fileCount,
        parent,
      });
      if (open) walk(node, depth + 1, node.path);
    }
    for (const file of [...dir.files].sort(byName)) {
      rows.push({
        type: "file",
        path: file.path,
        name: file.name,
        depth,
        symbolCount: file.symbolCount,
        parent,
      });
    }
  };
  walk(root, 0, null);
  return rows;
}

/**
 * Every folder path above `filePath`, outermost first (`a/b/c.js` → `a`, `a/b`).
 * Opening these reveals the file whether or not folders were compacted.
 * @param {string} filePath
 * @returns {string[]}
 */
export function ancestorDirs(filePath) {
  const parts = filePath.split("/").filter(Boolean);
  const out = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}
