// @ts-check

import { isExcluded, languageForPath } from "@strata/core";
import {
  declaredName,
  encodeSketch,
  splitIdentifierTokens,
  estimateContainment,
  scoreSymbolPair,
} from "./scoring.js";

const MIN_SPLIT_MERGE_TOKENS = 8;
const MIN_SPLIT_MERGE_CONTAINMENT = 0.6;
const MIN_SPLIT_MERGE_JACCARD = 0.2;
/**
 * A deleted symbol only splits (a new one only merges) when the pieces account for
 * at least this share of its code; otherwise it was deleted (written) and the pieces
 * merely resemble it.
 */
const MIN_SPLIT_MERGE_COVERAGE = 0.5;
/**
 * When the source keeps a successor, a piece only split off it if the piece's code left:
 * its containment in the source must exceed its containment in the successor by this
 * much (and symmetrically for merges: the absorbed code must be new in the target).
 */
const MIN_SPLIT_MERGE_CONTENT_SHIFT = 0.2;
const LSH_PAIR_THRESHOLD = 1000;
/**
 * Body similarity a name-evidence link needs when its only evidence is code that
 * encloses the symbols: an enclosing scope always loses a deleted symbol's name and
 * gains an added one's, so alone it cannot tell a rename from a replacement.
 */
const MIN_ENCLOSING_EVIDENCE_SIMILARITY = 0.5;
/** Word overlap (Jaccard) a name needs to break a tie between candidates. */
const MIN_NAME_TIEBREAK_SIMILARITY = 0.5;
const LSH_BAND_SLOTS = 8;

/**
 * @typedef {import("./scoring.js").SymbolSnapshot} SymbolSnapshot
 * @typedef {import("./scoring.js").ActiveSymbol} ActiveSymbol
 */

/**
 * The `lineage_state` columns of an active symbol: what a pending write batch
 * keeps until it is flushed, rather than the whole snapshot (sketch array,
 * identifier list, aliases).
 * @typedef {object} StateRow
 * @property {number} symbolId
 * @property {number} versionId
 * @property {string} path
 * @property {string} qualifiedName
 * @property {string} kind
 * @property {number} startLine
 * @property {number} endLine
 * @property {string} signatureHash
 * @property {string} bodyHash
 * @property {string} normalizedHash
 * @property {Buffer} encodedSketch
 * @property {number} tokenCount
 */

/**
 * @param {ActiveSymbol} sym
 * @returns {StateRow}
 */
function stateRow(sym) {
  return {
    symbolId: sym.symbolId,
    versionId: sym.versionId,
    path: sym.path,
    qualifiedName: sym.qualifiedName,
    kind: sym.kind,
    startLine: sym.startLine,
    endLine: sym.endLine,
    signatureHash: sym.signatureHash,
    bodyHash: sym.bodyHash,
    normalizedHash: sym.normalizedHash,
    encodedSketch: encodeSketch(sym.sketch),
    tokenCount: sym.tokenCount,
  };
}

/**
 * @typedef {object} CommitInput
 * @property {string} oid
 * @property {number} seq
 * @property {string|null} skippedReason
 */

/**
 * @typedef {object} FileChangeInput
 * @property {string} path
 * @property {string|null} oldPath
 * @property {string} status
 * @property {number|null} similarity
 * @property {string|null} oldBlob
 * @property {string|null} newBlob
 */

/**
 * @typedef {object} BlobLoadResult
 * @property {"ok"|"partial"|"skipped"|"failed"|"missing"} status
 * @property {SymbolSnapshot[]} symbols
 * @property {string|null} skipKind
 */

/**
 * @typedef {object} CommitMutations
 * @property {Array<{ id: number, kind: string, firstCommitSeq: number }>} newSymbols
 * @property {Array<{ symbolId: number, lastCommitSeq: number }>} closedSymbols
 * @property {Array<{ id: number, symbolId: number, commitOid: string, commitSeq: number, path: string, qualifiedName: string, kind: string, startLine: number, endLine: number, signatureHash: string, bodyHash: string, normalizedHash: string, bodyNormalizedHash: string|null, exactTokenHash: string|null, alphaHash: string|null }>} newVersions
 * @property {Array<{ fromVersion: number, toVersion: number, type: string, score: number, reason: string }>} newEdges
 * @property {StateRow[]} stateUpserts
 * @property {number[]} stateDeletes
 * @property {Array<{ commitOid: string, path: string, blobOid: string|null, kind: string, detail: string }>} issues
 */

/**
 * @param {SymbolSnapshot} a
 * @param {SymbolSnapshot} b
 * @returns {number}
 */
function compareSnapshots(a, b) {
  return (
    a.startLine - b.startLine ||
    a.qualifiedName.localeCompare(b.qualifiedName) ||
    a.kind.localeCompare(b.kind)
  );
}

/**
 * Whether a piece's code actually moved: it is found in `from` (containment given)
 * clearly more than in `stayed`, the symbol that kept the identity on the other side
 * (the source's successor for a split, the target's predecessor for a merge).
 * @param {{ sketch: number[], tokenCount: number }} piece
 * @param {number} containmentInFrom
 * @param {{ sketch: number[], tokenCount: number }} stayed
 */
function contentMoved(piece, containmentInFrom, stayed) {
  const { containment: inStayed } = estimateContainment(
    piece.sketch,
    piece.tokenCount,
    stayed.sketch,
    stayed.tokenCount,
  );
  return containmentInFrom - inStayed >= MIN_SPLIT_MERGE_CONTENT_SHIFT;
}

/**
 * `inner` lies within `outer`'s lines (and is not the same range). Code nested in a
 * symbol is still part of it, so it was not split off it or merged into it.
 * @param {{ startLine: number, endLine: number }} inner
 * @param {{ startLine: number, endLine: number }} outer
 */
function isNestedIn(inner, outer) {
  return (
    inner.startLine >= outer.startLine &&
    inner.endLine <= outer.endLine &&
    (inner.startLine !== outer.startLine || inner.endLine !== outer.endLine)
  );
}

/**
 * Share of `whole` accounted for by `pieces`.
 * @param {number} wholeTokens
 * @param {Array<{ tokens: number, containment: number }>} pieces
 */
function coverage(wholeTokens, pieces) {
  if (wholeTokens <= 0) return 0;
  let covered = 0;
  for (const piece of pieces) covered += piece.tokens * piece.containment;
  return covered / wholeTokens;
}

/**
 * @param {string} kindA
 * @param {string} kindB
 * @returns {boolean}
 */
function kindsCompatibleForSplitMerge(kindA, kindB) {
  if (kindA === kindB) return true;
  return (
    (kindA === "function" || kindA === "method") &&
    (kindB === "function" || kindB === "method")
  );
}

/**
 * @param {SymbolSnapshot[]} list
 * @returns {number}
 */
function maxEndLine(list) {
  let max = 1;
  for (const item of list) {
    if (item.endLine > max) max = item.endLine;
  }
  return max;
}

/**
 * Build a deterministic candidate index over old symbols using the first LSH_BAND_SLOTS MinHash slots.
 * @param {Array<{ idx: number, sym: SymbolSnapshot }>} oldEntries
 * @param {Array<{ idx: number, sym: SymbolSnapshot }>} newEntries
 * @returns {Array<[number, number]>}
 */
function generateBucketCandidateIndices(oldEntries, newEntries) {
  /** @type {Array<[number, number]>} */
  const pairs = [];
  if (oldEntries.length * newEntries.length <= LSH_PAIR_THRESHOLD) {
    for (const oldEntry of oldEntries) {
      for (const newEntry of newEntries) {
        pairs.push([oldEntry.idx, newEntry.idx]);
      }
    }
    return pairs;
  }

  /** @type {Array<Map<number, number[]>>} */
  const slotMaps = Array.from({ length: LSH_BAND_SLOTS }, () => new Map());
  for (const oldEntry of oldEntries) {
    for (let slot = 0; slot < LSH_BAND_SLOTS; slot += 1) {
      const value = oldEntry.sym.sketch[slot];
      if (value === undefined) continue;
      let bucket = slotMaps[slot].get(value);
      if (!bucket) {
        bucket = [];
        slotMaps[slot].set(value, bucket);
      }
      bucket.push(oldEntry.idx);
    }
  }

  for (const newEntry of newEntries) {
    /** @type {Set<number>} */
    const seenOld = new Set();
    for (let slot = 0; slot < LSH_BAND_SLOTS; slot += 1) {
      const value = newEntry.sym.sketch[slot];
      if (value === undefined) continue;
      const matches = slotMaps[slot].get(value);
      if (!matches) continue;
      for (const oldIdx of matches) seenOld.add(oldIdx);
    }
    const sortedOld = Array.from(seenOld).sort((a, b) => a - b);
    for (const oldIdx of sortedOld) {
      pairs.push([oldIdx, newEntry.idx]);
    }
  }
  return pairs;
}

/**
 * Compute similarity candidate scores for unmatched old/new symbols bucketed by kind.
 * @param {Array<{ idx: number, sym: SymbolSnapshot }>} oldItems
 * @param {Array<{ idx: number, sym: SymbolSnapshot }>} newItems
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ crossFile: boolean, oldMaxLine?: number, newMaxLine?: number }} options
 * @returns {{ limitExceeded: boolean, potentialPairs: number, candidates: Array<{ oldIdx: number, newIdx: number, breakdown: import("./scoring.js").ScoreBreakdown }> }}
 */
function findSimilarityCandidates(oldItems, newItems, config, options) {
  /** @type {Map<string, Array<{ idx: number, sym: SymbolSnapshot }>>} */
  const oldByKind = new Map();
  /** @type {Map<string, Array<{ idx: number, sym: SymbolSnapshot }>>} */
  const newByKind = new Map();

  for (const item of oldItems) {
    let list = oldByKind.get(item.sym.kind);
    if (!list) {
      list = [];
      oldByKind.set(item.sym.kind, list);
    }
    list.push(item);
  }
  for (const item of newItems) {
    let list = newByKind.get(item.sym.kind);
    if (!list) {
      list = [];
      newByKind.set(item.sym.kind, list);
    }
    list.push(item);
  }

  let potentialPairs = 0;
  for (const [kind, oldList] of oldByKind) {
    const newList = newByKind.get(kind);
    if (newList) potentialPairs += oldList.length * newList.length;
  }

  if (
    !options.crossFile &&
    potentialPairs > config.limits.maxCandidatePairsPerFile
  ) {
    return { limitExceeded: true, potentialPairs, candidates: [] };
  }

  const weights = config.lineage.weights;
  const threshold = config.lineage.similarityThreshold;
  const activeOtherWeight = options.crossFile
    ? weights.signature + weights.context
    : weights.signature + weights.position + weights.context;
  const totalWeight = options.crossFile
    ? weights.body + activeOtherWeight
    : weights.body + activeOtherWeight;
  const minBodySimilarity =
    weights.body > 0
      ? Math.max(
          0,
          (threshold * totalWeight - activeOtherWeight) / weights.body,
        )
      : 0;

  /** @type {Array<{ oldIdx: number, newIdx: number, breakdown: import("./scoring.js").ScoreBreakdown }>} */
  const candidates = [];
  let evaluatedPairs = 0;

  const kinds = Array.from(oldByKind.keys()).sort();
  for (const kind of kinds) {
    const oldList = oldByKind.get(kind);
    const newList = newByKind.get(kind);
    if (!oldList || !newList) continue;

    const indexPairs = generateBucketCandidateIndices(oldList, newList);
    if (
      options.crossFile &&
      evaluatedPairs + indexPairs.length >
        config.limits.maxCandidatePairsPerFile
    ) {
      return {
        limitExceeded: true,
        potentialPairs: evaluatedPairs + indexPairs.length,
        candidates: [],
      };
    }
    evaluatedPairs += indexPairs.length;

    /** @type {Map<number, SymbolSnapshot>} */
    const oldLookup = new Map(oldList.map((entry) => [entry.idx, entry.sym]));
    /** @type {Map<number, SymbolSnapshot>} */
    const newLookup = new Map(newList.map((entry) => [entry.idx, entry.sym]));

    for (const [oldIdx, newIdx] of indexPairs) {
      const oldSym = oldLookup.get(oldIdx);
      const newSym = newLookup.get(newIdx);
      if (!oldSym || !newSym) continue;

      if (oldSym.tokenCount >= 5 && newSym.tokenCount >= 5) {
        const minTok = Math.min(oldSym.tokenCount, newSym.tokenCount);
        const maxTok = Math.max(oldSym.tokenCount, newSym.tokenCount);
        if (minTok / maxTok < minBodySimilarity * 0.75) continue;
      }

      const breakdown = scoreSymbolPair(oldSym, newSym, weights, options);
      if (breakdown.score >= threshold) {
        candidates.push({ oldIdx, newIdx, breakdown });
      }
    }
  }

  return { limitExceeded: false, potentialPairs, candidates };
}

/**
 * A symbol's declared name for name evidence: `#` dropped, `default` ignored.
 * @param {string} qualifiedName
 * @returns {string|null}
 */
function evidenceName(qualifiedName) {
  const name = declaredName(qualifiedName);
  if (name === null) return null;
  const bare = name.startsWith("#") ? name.slice(1) : name;
  return bare === "" || bare === "default" ? null : bare;
}

/**
 * Tier 4c (see matchCommit): link unmatched deleted and added symbols by name
 * evidence. Mutates the file contexts' matched flags and `crossPrimaryMatches`.
 * @param {{
 *   fileContexts: Array<{ oldPath: string, newPath: string, oldBlob: string|null, isCopy: boolean, isFileRename: boolean, oldSymbols: ActiveSymbol[], newSymbols: SymbolSnapshot[], oldMatched: boolean[], newMatched: boolean[], primaryMatches: Array<{ oi: number, ni: number }> }>,
 *   crossPrimaryMatches: Array<{ oldFi: number, oi: number, newFi: number, ni: number, type: string, score: number, reason: string }>,
 *   loadBlob: (blobOid: string, path: string) => BlobLoadResult,
 *   weights: import("@strata/core/config").StrataConfig["lineage"]["weights"],
 * }} input
 */
function matchByNameEvidence({
  fileContexts,
  crossPrimaryMatches,
  loadBlob,
  weights,
}) {
  /** @type {Array<{ fi: number, oi: number, sym: ActiveSymbol, name: string }>} */
  const deleted = [];
  /** @type {Array<{ fi: number, ni: number, sym: SymbolSnapshot, path: string, name: string }>} */
  const added = [];
  fileContexts.forEach((ctx, fi) => {
    if (!ctx.isCopy) {
      ctx.oldSymbols.forEach((sym, oi) => {
        const name = evidenceName(sym.qualifiedName);
        if (!ctx.oldMatched[oi] && name) deleted.push({ fi, oi, sym, name });
      });
    }
    ctx.newSymbols.forEach((sym, ni) => {
      const name = evidenceName(sym.qualifiedName);
      if (!ctx.newMatched[ni] && name) {
        added.push({ fi, ni, sym, path: ctx.newPath, name });
      }
    });
  });
  if (deleted.length === 0 || added.length === 0) return;

  /** @param {{ startLine: number, endLine: number }} outer @param {{ startLine: number, endLine: number }} inner */
  const encloses = (outer, inner) =>
    outer.startLine <= inner.startLine && outer.endLine >= inner.endLine;

  /**
   * @param {{ fi: number, oi: number, sym: ActiveSymbol }} d
   * @param {{ fi: number, ni: number, sym: SymbolSnapshot, path: string }} a
   * @param {string} type
   * @param {string} reason
   */
  const link = (d, a, type, reason) => {
    fileContexts[d.fi].oldMatched[d.oi] = true;
    fileContexts[a.fi].newMatched[a.ni] = true;
    const b = scoreSymbolPair(d.sym, a.sym, weights, {
      crossFile: d.sym.path !== a.path,
    });
    crossPrimaryMatches.push({
      oldFi: d.fi,
      oi: d.oi,
      newFi: a.fi,
      ni: a.ni,
      type,
      score: b.score,
      reason: `${reason}, body similarity ${b.bodySimilarity.toFixed(2)}`,
    });
    linkChildren(d, a);
  };
  /**
   * Carry a linked pair's unmatched nested symbols along: a child whose name,
   * with the old parent's name replaced by the new one, is the name of exactly one
   * unmatched symbol inside the new parent (`<anon@delay:1>`, `Ky.#x.y` -> `x.y`).
   * @param {{ fi: number, oi: number, sym: ActiveSymbol }} d
   * @param {{ fi: number, ni: number, sym: SymbolSnapshot, path: string }} a
   */
  const linkChildren = (d, a) => {
    const oldCtx = fileContexts[d.fi];
    const newCtx = fileContexts[a.fi];
    /** @type {Map<string, number[]>} */
    const newByName = new Map();
    newCtx.newSymbols.forEach((sym, ni) => {
      if (newCtx.newMatched[ni] || !encloses(a.sym, sym) || ni === a.ni) return;
      newByName.set(sym.qualifiedName, [
        ...(newByName.get(sym.qualifiedName) ?? []),
        ni,
      ]);
    });
    /** @type {Array<{ oi: number, ni: number }>} */
    const pairs = [];
    /** @type {Map<string, number>} */
    const oldNameCount = new Map();
    const children = oldCtx.oldSymbols
      .map((sym, oi) => ({ sym, oi }))
      .filter(
        ({ sym, oi }) =>
          !oldCtx.oldMatched[oi] &&
          oi !== d.oi &&
          sym.path === d.sym.path &&
          encloses(d.sym, sym) &&
          sym.qualifiedName.includes(d.sym.qualifiedName),
      );
    for (const { sym } of children) {
      oldNameCount.set(
        sym.qualifiedName,
        (oldNameCount.get(sym.qualifiedName) ?? 0) + 1,
      );
    }
    for (const { sym, oi } of children) {
      if (oldNameCount.get(sym.qualifiedName) !== 1) continue;
      const mapped = sym.qualifiedName
        .split(d.sym.qualifiedName)
        .join(a.sym.qualifiedName);
      const targets = newByName.get(mapped) ?? [];
      if (targets.length === 1) pairs.push({ oi, ni: targets[0] });
    }
    for (const { oi, ni } of pairs) {
      const child = oldCtx.oldSymbols[oi];
      const target = newCtx.newSymbols[ni];
      oldCtx.oldMatched[oi] = true;
      newCtx.newMatched[ni] = true;
      const b = scoreSymbolPair(child, target, weights, {
        crossFile: child.path !== a.path,
      });
      crossPrimaryMatches.push({
        oldFi: d.fi,
        oi,
        newFi: a.fi,
        ni,
        type:
          child.path !== a.path || newCtx.isFileRename ? "moved" : "modified",
        score: b.score,
        reason: `inside ${d.sym.qualifiedName} -> ${a.sym.qualifiedName}, linked by name evidence, body similarity ${b.bodySimilarity.toFixed(2)}`,
      });
    }
  };
  /**
   * @param {{ sym: ActiveSymbol }} d
   * @param {{ fi: number, sym: SymbolSnapshot, path: string }} a
   */
  const edgeType = (d, a) =>
    d.sym.path !== a.path || fileContexts[a.fi].isFileRename
      ? "moved"
      : declaredName(d.sym.qualifiedName) === declaredName(a.sym.qualifiedName)
        ? "modified"
        : "renamed";

  // Same name, other file.
  /** @type {Map<string, { d: typeof deleted, a: typeof added }>} */
  const byName = new Map();
  for (const d of deleted) {
    const entry = byName.get(d.name) ?? { d: [], a: [] };
    entry.d.push(d);
    byName.set(d.name, entry);
  }
  for (const a of added) {
    const entry = byName.get(a.name);
    if (entry) entry.a.push(a);
  }
  for (const name of [...byName.keys()].sort()) {
    const entry = /** @type {{ d: typeof deleted, a: typeof added }} */ (
      byName.get(name)
    );
    if (entry.d.length !== 1 || entry.a.length !== 1) continue;
    const [d] = entry.d;
    const [a] = entry.a;
    if (d.sym.path === a.path) continue;
    if (!kindsCompatibleForSplitMerge(d.sym.kind, a.sym.kind)) continue;
    link(
      d,
      a,
      "moved",
      `only ${name} deleted and only ${name} added in this commit, moved ${d.sym.path} -> ${a.path}`,
    );
  }

  // References switched, from code that survives the commit.
  const remainingDeleted = deleted.filter(
    (d) => !fileContexts[d.fi].oldMatched[d.oi],
  );
  const remainingAdded = added.filter(
    (a) => !fileContexts[a.fi].newMatched[a.ni],
  );
  if (remainingDeleted.length === 0 || remainingAdded.length === 0) return;
  /** @type {Map<string, typeof remainingDeleted>} */
  const deletedByName = new Map();
  for (const d of remainingDeleted) {
    deletedByName.set(d.name, [...(deletedByName.get(d.name) ?? []), d]);
  }
  /** @type {Map<string, typeof remainingAdded>} */
  const addedByName = new Map();
  for (const a of remainingAdded) {
    addedByName.set(a.name, [...(addedByName.get(a.name) ?? []), a]);
  }

  /** Old symbols' refs, read from the old blob's cached parse (lazily per file). */
  /** @type {Map<number, Map<string, string|undefined>>} */
  const oldRefsByFile = new Map();
  /** @param {number} fi @param {ActiveSymbol} sym */
  const oldRefs = (fi, sym) => {
    let byKey = oldRefsByFile.get(fi);
    if (!byKey) {
      byKey = new Map();
      const ctx = fileContexts[fi];
      if (ctx.oldBlob) {
        const result = loadBlob(ctx.oldBlob, ctx.oldPath);
        for (const s of result.symbols) {
          byKey.set(`${s.qualifiedName}\u0000${s.startLine}`, s.refs);
        }
      }
      oldRefsByFile.set(fi, byKey);
    }
    return byKey.get(`${sym.qualifiedName}\u0000${sym.startLine}`);
  };
  /** A ref's name: `.name` (a property) and `#name` (private) count as `name`. */
  /** @param {string} ref */
  const bare = (ref) => ref.replace(/^\.?#?/, "");

  const survivors = [
    ...fileContexts.flatMap((ctx, fi) =>
      ctx.primaryMatches.map((m) => ({
        oldFi: fi,
        oi: m.oi,
        newFi: fi,
        ni: m.ni,
      })),
    ),
    ...crossPrimaryMatches,
  ];

  /** @type {Map<string, { d: (typeof remainingDeleted)[number], a: (typeof remainingAdded)[number], outside: string[], enclosing: string[] }>} */
  const support = new Map();
  for (const pair of survivors) {
    const oldSym = fileContexts[pair.oldFi].oldSymbols[pair.oi];
    const newSym = fileContexts[pair.newFi].newSymbols[pair.ni];
    const packedBefore = oldRefs(pair.oldFi, oldSym);
    const packedAfter = newSym.refs;
    if (packedBefore === undefined || packedAfter === undefined) continue;
    const before = packedBefore === "" ? [] : packedBefore.split("\u0000");
    const after = packedAfter === "" ? [] : packedAfter.split("\u0000");
    // Compared as written (`quality` and `obj.quality` differ), then by name.
    const beforeSet = new Set(before);
    const afterSet = new Set(after);
    const gone = [
      ...new Set(
        before
          .filter((r) => !afterSet.has(r))
          .map(bare)
          .filter((r) => deletedByName.has(r)),
      ),
    ];
    const came = [
      ...new Set(
        after
          .filter((r) => !beforeSet.has(r))
          .map(bare)
          .filter((r) => addedByName.has(r)),
      ),
    ];
    if (gone.length === 0 || came.length === 0) continue;
    const newPath = fileContexts[pair.newFi].newPath;
    for (const n of gone) {
      for (const d of deletedByName.get(n) ?? []) {
        for (const m of came) {
          for (const a of addedByName.get(m) ?? []) {
            if (!kindsCompatibleForSplitMerge(d.sym.kind, a.sym.kind)) continue;
            const key = `${d.fi}:${d.oi}>${a.fi}:${a.ni}`;
            const entry = support.get(key) ?? {
              d,
              a,
              outside: [],
              enclosing: [],
            };
            const enclosingD =
              oldSym.path === d.sym.path && encloses(oldSym, d.sym);
            const enclosingA = newPath === a.path && encloses(newSym, a.sym);
            (enclosingD || enclosingA ? entry.enclosing : entry.outside).push(
              newSym.qualifiedName,
            );
            support.set(key, entry);
          }
        }
      }
    }
  }
  // Evidence from enclosing code alone also needs similar bodies.
  const accepted = [...support.values()].filter((entry) => {
    if (entry.outside.length > 0) return true;
    const b = scoreSymbolPair(entry.d.sym, entry.a.sym, weights, {
      crossFile: entry.d.sym.path !== entry.a.path,
    });
    return b.bodySimilarity >= MIN_ENCLOSING_EVIDENCE_SIMILARITY;
  });
  // Each symbol takes its only candidate; with several, the one whose name shares
  // clearly the most words with it (`cloneSearchParametersForInitHook` ->
  // `cloneSearchParameters` over `cloneRetryOptions`). A pair must be chosen
  // from both sides.
  /** @param {string} x @param {string} y */
  const nameSimilarity = (x, y) => {
    const a = new Set(splitIdentifierTokens(x));
    const b = new Set(splitIdentifierTokens(y));
    const shared = [...a].filter((t) => b.has(t)).length;
    const union = new Set([...a, ...b]).size;
    return union === 0 ? 0 : shared / union;
  };
  /** @param {Array<(typeof accepted)[number]>} options */
  const choose = (options) => {
    if (options.length === 1) return options[0];
    const ranked = options
      .map((entry) => ({
        entry,
        sim: nameSimilarity(entry.d.name, entry.a.name),
      }))
      .sort((x, y) => y.sim - x.sim);
    return ranked[0].sim >= MIN_NAME_TIEBREAK_SIMILARITY &&
      ranked[0].sim > ranked[1].sim
      ? ranked[0].entry
      : null;
  };
  /** @type {Map<string, Array<(typeof accepted)[number]>>} */
  const byDeleted = new Map();
  /** @type {Map<string, Array<(typeof accepted)[number]>>} */
  const byAdded = new Map();
  for (const entry of accepted) {
    const dKey = `${entry.d.fi}:${entry.d.oi}`;
    const aKey = `${entry.a.fi}:${entry.a.ni}`;
    byDeleted.set(dKey, [...(byDeleted.get(dKey) ?? []), entry]);
    byAdded.set(aKey, [...(byAdded.get(aKey) ?? []), entry]);
  }
  accepted.sort(
    (x, y) =>
      x.d.fi - y.d.fi || x.d.oi - y.d.oi || x.a.fi - y.a.fi || x.a.ni - y.a.ni,
  );
  for (const entry of accepted) {
    const fromDeleted = choose(
      byDeleted.get(`${entry.d.fi}:${entry.d.oi}`) ?? [],
    );
    const fromAdded = choose(byAdded.get(`${entry.a.fi}:${entry.a.ni}`) ?? []);
    if (fromDeleted !== entry || fromAdded !== entry) continue;
    const users = [...new Set([...entry.outside, ...entry.enclosing])]
      .sort()
      .slice(0, 3)
      .join(", ");
    const where =
      entry.d.sym.path !== entry.a.path
        ? `, moved ${entry.d.sym.path} -> ${entry.a.path}`
        : "";
    link(
      entry.d,
      entry.a,
      edgeType(entry.d, entry.a),
      `references switched from ${entry.d.name} to ${entry.a.name} in ${users}${where}`,
    );
  }
}

/**
 * Match symbols for a single commit and update `currentState` deterministically.
 * @param {CommitInput} commit
 * @param {FileChangeInput[]} changes
 * @param {Map<string, ActiveSymbol[]>} currentState
 * @param {(blobOid: string, path: string) => BlobLoadResult} loadBlob
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ nextSymbolId: () => number, nextVersionId: () => number }} allocIds
 * @returns {CommitMutations}
 */
export function matchCommit(
  commit,
  changes,
  currentState,
  loadBlob,
  config,
  allocIds,
) {
  /** @type {CommitMutations} */
  const mutations = {
    newSymbols: [],
    closedSymbols: [],
    newVersions: [],
    newEdges: [],
    stateUpserts: [],
    stateDeletes: [],
    issues: [],
  };

  // Commits skipped by the symbol pass (e.g. over the file cap) load no blobs: their
  // files keep their prior state, recorded as stale, and the change shows at each
  // file's next parsed commit. Using whatever blob happens to be cached would make
  // lineage depend on later commits (a blob is cached once a later diff parses it),
  // so one full run and full-plus-incremental runs would disagree. Deletes and
  // renames still apply.
  const skippedCommit = commit.skippedReason !== null;

  /**
   * @typedef {object} FileContext
   * @property {string} oldPath
   * @property {string} newPath
   * @property {string|null} oldBlob
   * @property {string} status
   * @property {boolean} isFileRename
   * @property {boolean} isCopy
   * @property {ActiveSymbol[]} oldSymbols
   * @property {SymbolSnapshot[]} newSymbols
   * @property {boolean[]} oldMatched
   * @property {boolean[]} newMatched
   * @property {Array<{ oi: number, ni: number }>} unchangedPairs
   * @property {Array<{ oi: number, ni: number, type: string, score: number, reason: string, tier: number }>} primaryMatches
   * @property {Array<{ oi: number, ni: number, type: string, score: number, reason: string }>} extraEdges
   * @property {boolean} candidateLimitExceeded
   */

  /** @type {Set<string>} */
  const consumedOldPaths = new Set();
  /** @type {Map<string, ActiveSymbol[]>} */
  const preservedPaths = new Map();
  /** @type {FileContext[]} */
  const fileContexts = [];

  for (const change of changes) {
    const oldPath =
      (change.status === "R" || change.status === "C") && change.oldPath
        ? change.oldPath
        : change.path;

    /** @type {ActiveSymbol[]} */
    let oldSymbols = [];
    if (change.status === "A") {
      oldSymbols = [];
    } else if (change.status === "C") {
      oldSymbols = currentState.get(oldPath) ?? [];
    } else {
      oldSymbols = currentState.get(oldPath) ?? [];
      consumedOldPaths.add(oldPath);
    }

    /** @type {SymbolSnapshot[]} */
    let newSymbols = [];
    let preserveOld = false;

    if (change.status !== "D" && change.newBlob !== null) {
      const supported =
        languageForPath(change.path) !== null &&
        !isExcluded(change.path, config.exclude);
      if (supported) {
        /** @type {BlobLoadResult} */
        const blobResult = skippedCommit
          ? { status: "missing", symbols: [], skipKind: null }
          : loadBlob(change.newBlob, change.path);
        const shouldPreserve =
          blobResult.status === "failed" ||
          blobResult.status === "missing" ||
          (blobResult.status === "skipped" &&
            blobResult.skipKind === "blob_too_large");

        if (shouldPreserve) {
          if (
            change.status === "M" ||
            change.status === "T" ||
            change.status === "R"
          ) {
            preserveOld = true;
            if (oldSymbols.length > 0) {
              const updatedOld = oldSymbols.map((sym) => ({
                ...sym,
                path: change.path,
              }));
              preservedPaths.set(change.path, updatedOld);
              if (oldPath !== change.path) {
                for (const sym of updatedOld) {
                  mutations.stateUpserts.push(stateRow(sym));
                }
              }
            }
            mutations.issues.push(
              skippedCommit && blobResult.status === "missing"
                ? {
                    commitOid: commit.oid,
                    path: change.path,
                    blobOid: change.newBlob,
                    kind: "skipped_commit_stale_state",
                    detail: `Commit skipped for symbol indexing (${commit.skippedReason}); ${oldSymbols.length} symbol(s) at ${change.path} keep their prior state until the file changes again`,
                  }
                : {
                    commitOid: commit.oid,
                    path: change.path,
                    blobOid: change.newBlob,
                    kind: "unparseable_blob_preserved_state",
                    detail: `Preserved ${oldSymbols.length} prior symbol(s) at ${change.path} because blob ${change.newBlob} had status '${blobResult.status}'`,
                  },
            );
          } else if (
            skippedCommit &&
            blobResult.status === "missing" &&
            (change.status === "A" || change.status === "C")
          ) {
            mutations.issues.push({
              commitOid: commit.oid,
              path: change.path,
              blobOid: change.newBlob,
              kind: "skipped_commit_stale_state",
              detail: `Commit skipped for symbol indexing (${commit.skippedReason}); symbols added at ${change.path} appear at the next commit that changes the file`,
            });
          }
        } else if (
          blobResult.status === "ok" ||
          blobResult.status === "partial"
        ) {
          newSymbols = blobResult.symbols.slice().sort(compareSnapshots);
        }
      }
    }

    if (preserveOld) continue;

    fileContexts.push({
      oldPath,
      newPath: change.path,
      oldBlob: change.oldBlob,
      status: change.status,
      isFileRename: change.status === "R" && oldPath !== change.path,
      isCopy: change.status === "C",
      oldSymbols,
      newSymbols,
      oldMatched: new Array(oldSymbols.length).fill(false),
      newMatched: new Array(newSymbols.length).fill(false),
      unchangedPairs: [],
      primaryMatches: [],
      extraEdges: [],
      candidateLimitExceeded: false,
    });
  }

  // Phase 2: Per-file Tiers 1, 2, 3 and in-file Splits/Merges
  for (const ctx of fileContexts) {
    const oldMaxLine = maxEndLine(ctx.oldSymbols);
    const newMaxLine = maxEndLine(ctx.newSymbols);

    // Tier 1: Exact identity (same kind + qualifiedName)
    /** @type {Map<string, number[]>} */
    const oldByIdentity = new Map();
    /** @type {Map<string, number[]>} */
    const newByIdentity = new Map();

    ctx.oldSymbols.forEach((sym, oi) => {
      const key = `${sym.kind}\u0000${sym.qualifiedName}`;
      let list = oldByIdentity.get(key);
      if (!list) {
        list = [];
        oldByIdentity.set(key, list);
      }
      list.push(oi);
    });
    ctx.newSymbols.forEach((sym, ni) => {
      const key = `${sym.kind}\u0000${sym.qualifiedName}`;
      let list = newByIdentity.get(key);
      if (!list) {
        list = [];
        newByIdentity.set(key, list);
      }
      list.push(ni);
    });

    const identityKeys = Array.from(oldByIdentity.keys()).sort();
    for (const key of identityKeys) {
      const oldIndices = oldByIdentity.get(key);
      const newIndices = newByIdentity.get(key);
      if (!oldIndices || !newIndices) continue;

      // Pass 1a: Exact hash equality
      for (const oi of oldIndices) {
        if (ctx.oldMatched[oi]) continue;
        const oldSym = ctx.oldSymbols[oi];
        for (const ni of newIndices) {
          if (ctx.newMatched[ni]) continue;
          const newSym = ctx.newSymbols[ni];
          if (
            oldSym.signatureHash === newSym.signatureHash &&
            oldSym.bodyHash === newSym.bodyHash &&
            oldSym.normalizedHash === newSym.normalizedHash
          ) {
            ctx.oldMatched[oi] = true;
            ctx.newMatched[ni] = true;
            if (!ctx.isFileRename && !ctx.isCopy) {
              ctx.unchangedPairs.push({ oi, ni });
            } else {
              const verb = ctx.isCopy ? "copied" : "moved";
              ctx.primaryMatches.push({
                oi,
                ni,
                type: ctx.isCopy ? "moved" : "moved",
                score: 1,
                reason: `exact match, ${verb} ${ctx.oldPath} -> ${ctx.newPath}`,
                tier: 1,
              });
            }
            break;
          }
        }
      }

      // Pass 1b: Same qualifiedName + kind, hashes differ
      const remOld = oldIndices.filter((oi) => !ctx.oldMatched[oi]);
      const remNew = newIndices.filter((ni) => !ctx.newMatched[ni]);
      if (remOld.length > 0 && remNew.length > 0) {
        /** @type {Array<{ oi: number, ni: number, breakdown: import("./scoring.js").ScoreBreakdown }>} */
        const pairs = [];
        for (const oi of remOld) {
          for (const ni of remNew) {
            pairs.push({
              oi,
              ni,
              breakdown: scoreSymbolPair(
                ctx.oldSymbols[oi],
                ctx.newSymbols[ni],
                config.lineage.weights,
                { crossFile: false, oldMaxLine, newMaxLine },
              ),
            });
          }
        }
        pairs.sort(
          (a, b) =>
            b.breakdown.score - a.breakdown.score || a.oi - b.oi || a.ni - b.ni,
        );
        for (const pair of pairs) {
          if (ctx.oldMatched[pair.oi] || ctx.newMatched[pair.ni]) continue;
          ctx.oldMatched[pair.oi] = true;
          ctx.newMatched[pair.ni] = true;
          const oldSym = ctx.oldSymbols[pair.oi];
          const newSym = ctx.newSymbols[pair.ni];
          const b = pair.breakdown;
          let reason;
          if (ctx.isFileRename) {
            reason = `same qualified name and kind, moved ${ctx.oldPath} -> ${ctx.newPath}, body similarity ${b.bodySimilarity.toFixed(2)}`;
          } else if (oldSym.normalizedHash === newSym.normalizedHash) {
            reason = `same qualified name and kind in ${ctx.newPath}; formatting/comments only (normalized hash unchanged)`;
          } else if (oldSym.signatureHash === newSym.signatureHash) {
            reason = `same qualified name and kind in ${ctx.newPath}; signature unchanged, body similarity ${b.bodySimilarity.toFixed(2)}`;
          } else {
            reason = `same qualified name and kind in ${ctx.newPath}; signature changed, body similarity ${b.bodySimilarity.toFixed(2)}`;
          }
          ctx.primaryMatches.push({
            oi: pair.oi,
            ni: pair.ni,
            type: ctx.isFileRename || ctx.isCopy ? "moved" : "modified",
            score:
              oldSym.normalizedHash === newSym.normalizedHash ? 0.99 : b.score,
            reason,
            tier: 1,
          });
        }
      }
    }

    // Tier 1c: the old name survives as an alias of a new symbol
    // (`req.old = req.new = function () {}`): a rename that keeps the old name for
    // compatibility, matched whatever happened to the body.
    /** @type {Map<string, number[]>} */
    const oldUnmatchedByName = new Map();
    ctx.oldSymbols.forEach((sym, oi) => {
      if (ctx.oldMatched[oi]) return;
      const key = `${sym.kind}\u0000${sym.qualifiedName}`;
      const list = oldUnmatchedByName.get(key);
      if (list) list.push(oi);
      else oldUnmatchedByName.set(key, [oi]);
    });
    ctx.newSymbols.forEach((newSym, ni) => {
      if (ctx.newMatched[ni] || !newSym.aliases?.length) return;
      for (const alias of newSym.aliases) {
        const candidates = oldUnmatchedByName.get(
          `${newSym.kind}\u0000${alias}`,
        );
        const oi = candidates?.find((i) => !ctx.oldMatched[i]);
        if (oi === undefined) continue;
        ctx.oldMatched[oi] = true;
        ctx.newMatched[ni] = true;
        const movePart =
          ctx.isFileRename || ctx.isCopy
            ? `, moved ${ctx.oldPath} -> ${ctx.newPath}`
            : ` in ${ctx.newPath}`;
        ctx.primaryMatches.push({
          oi,
          ni,
          type: ctx.isFileRename || ctx.isCopy ? "moved" : "renamed",
          score: 1,
          reason: `renamed ${alias} -> ${newSym.qualifiedName}${movePart}; the old name is kept as an alias`,
          tier: 1,
        });
        break;
      }
    });

    // Tier 2: Identical bodyHash among remaining unmatched
    /** @type {Map<string, number[]>} */
    const oldByBody = new Map();
    /** @type {Map<string, number[]>} */
    const newByBody = new Map();
    ctx.oldSymbols.forEach((sym, oi) => {
      if (ctx.oldMatched[oi] || !sym.bodyHash) return;
      let list = oldByBody.get(sym.bodyHash);
      if (!list) {
        list = [];
        oldByBody.set(sym.bodyHash, list);
      }
      list.push(oi);
    });
    ctx.newSymbols.forEach((sym, ni) => {
      if (ctx.newMatched[ni] || !sym.bodyHash) return;
      let list = newByBody.get(sym.bodyHash);
      if (!list) {
        list = [];
        newByBody.set(sym.bodyHash, list);
      }
      list.push(ni);
    });

    const bodyHashes = Array.from(oldByBody.keys()).sort();
    for (const hash of bodyHashes) {
      const oldIndices = oldByBody.get(hash);
      const newIndices = newByBody.get(hash);
      if (!oldIndices || !newIndices) continue;

      /** @type {Array<{ oi: number, ni: number, sameKind: number, score: number }>} */
      const pairs = [];
      for (const oi of oldIndices) {
        for (const ni of newIndices) {
          const oldSym = ctx.oldSymbols[oi];
          const newSym = ctx.newSymbols[ni];
          const breakdown = scoreSymbolPair(
            oldSym,
            newSym,
            config.lineage.weights,
            { crossFile: false, oldMaxLine, newMaxLine },
          );
          pairs.push({
            oi,
            ni,
            sameKind: oldSym.kind === newSym.kind ? 1 : 0,
            score: breakdown.score,
          });
        }
      }
      pairs.sort(
        (a, b) =>
          b.sameKind - a.sameKind ||
          b.score - a.score ||
          a.oi - b.oi ||
          a.ni - b.ni,
      );
      for (const pair of pairs) {
        if (ctx.oldMatched[pair.oi] || ctx.newMatched[pair.ni]) continue;
        ctx.oldMatched[pair.oi] = true;
        ctx.newMatched[pair.ni] = true;
        const oldSym = ctx.oldSymbols[pair.oi];
        const newSym = ctx.newSymbols[pair.ni];
        const type =
          ctx.isFileRename || ctx.isCopy
            ? "moved"
            : declaredName(oldSym.qualifiedName) ===
                declaredName(newSym.qualifiedName)
              ? "modified"
              : "renamed";
        const movePart =
          ctx.isFileRename || ctx.isCopy
            ? `, moved ${ctx.oldPath} -> ${ctx.newPath}`
            : ` in ${ctx.newPath}`;
        ctx.primaryMatches.push({
          oi: pair.oi,
          ni: pair.ni,
          type,
          score: 1,
          reason: `identical body hash${movePart}, renamed ${oldSym.qualifiedName} -> ${newSym.qualifiedName}`,
          tier: 2,
        });
      }
    }

    // Tier 3: Similarity among remaining same-kind symbols
    const unmatchedOldEntries = ctx.oldSymbols
      .map((sym, idx) => ({ idx, sym }))
      .filter((entry) => !ctx.oldMatched[entry.idx]);
    const unmatchedNewEntries = ctx.newSymbols
      .map((sym, idx) => ({ idx, sym }))
      .filter((entry) => !ctx.newMatched[entry.idx]);

    const tier3 = findSimilarityCandidates(
      unmatchedOldEntries,
      unmatchedNewEntries,
      config,
      { crossFile: false, oldMaxLine, newMaxLine },
    );

    if (tier3.limitExceeded) {
      ctx.candidateLimitExceeded = true;
      mutations.issues.push({
        commitOid: commit.oid,
        path: ctx.newPath,
        blobOid: null,
        kind: "candidate_limit_exceeded",
        detail: `Tier 3 similarity skipped for ${ctx.newPath}: ${tier3.potentialPairs} candidate pairs exceeds maxCandidatePairsPerFile (${config.limits.maxCandidatePairsPerFile})`,
      });
      continue;
    }

    tier3.candidates.sort(
      (a, b) =>
        b.breakdown.score - a.breakdown.score ||
        a.oldIdx - b.oldIdx ||
        a.newIdx - b.newIdx,
    );

    for (const candidate of tier3.candidates) {
      if (
        ctx.oldMatched[candidate.oldIdx] ||
        ctx.newMatched[candidate.newIdx]
      ) {
        continue;
      }
      ctx.oldMatched[candidate.oldIdx] = true;
      ctx.newMatched[candidate.newIdx] = true;
      const oldSym = ctx.oldSymbols[candidate.oldIdx];
      const newSym = ctx.newSymbols[candidate.newIdx];
      const b = candidate.breakdown;
      const type =
        ctx.isFileRename || ctx.isCopy
          ? "moved"
          : declaredName(oldSym.qualifiedName) ===
              declaredName(newSym.qualifiedName)
            ? "modified"
            : "renamed";
      const parts = [
        `body similarity ${b.bodySimilarity.toFixed(2)}`,
        `signature similarity ${b.signatureSimilarity.toFixed(2)}`,
      ];
      if (ctx.isFileRename || ctx.isCopy) {
        parts.push(`moved ${ctx.oldPath} -> ${ctx.newPath}`);
      }
      if (oldSym.qualifiedName !== newSym.qualifiedName) {
        parts.push(
          `renamed ${oldSym.qualifiedName} -> ${newSym.qualifiedName}`,
        );
      }
      ctx.primaryMatches.push({
        oi: candidate.oldIdx,
        ni: candidate.newIdx,
        type,
        score: b.score,
        reason: parts.join(", "),
        tier: 3,
      });
    }

    // Tier 6 (in-file): Splits & Merges
    if (ctx.isCopy) continue;

    /** @type {Map<number, { idx: number, match: typeof ctx.primaryMatches[number] }>} */
    const primaryByOld = new Map();
    /** @type {Map<number, { idx: number, match: typeof ctx.primaryMatches[number] }>} */
    const primaryByNew = new Map();
    ctx.primaryMatches.forEach((match, idx) => {
      primaryByOld.set(match.oi, { idx, match });
      primaryByNew.set(match.ni, { idx, match });
    });

    // 6a. In-file splits: one old symbol -> 2+ new symbols (or modified shrunk old -> extracted new)
    /** @type {Map<number, Array<{ oi: number, score: number, containment: number, jaccard: number }>>} */
    const splitSourcesForNew = new Map();
    for (let ni = 0; ni < ctx.newSymbols.length; ni += 1) {
      if (ctx.newMatched[ni]) continue;
      const newSym = ctx.newSymbols[ni];
      if (newSym.tokenCount < MIN_SPLIT_MERGE_TOKENS) continue;

      for (let oi = 0; oi < ctx.oldSymbols.length; oi += 1) {
        const oldSym = ctx.oldSymbols[oi];
        if (!kindsCompatibleForSplitMerge(oldSym.kind, newSym.kind)) continue;
        if (oldSym.tokenCount <= newSym.tokenCount) continue;

        const existingPrimary = primaryByOld.get(oi);
        /** @type {SymbolSnapshot|null} */
        let primaryNew = null;
        if (existingPrimary) {
          primaryNew = ctx.newSymbols[existingPrimary.match.ni];
          if (primaryNew.tokenCount >= oldSym.tokenCount) continue;
          if (isNestedIn(newSym, primaryNew)) continue;
        } else if (ctx.oldMatched[oi]) {
          // Matched in Tier 1 exact-unchanged or Tier 2 identical-body: cannot have split
          continue;
        }

        const { jaccard, containment } = estimateContainment(
          newSym.sketch,
          newSym.tokenCount,
          oldSym.sketch,
          oldSym.tokenCount,
        );
        if (primaryNew && !contentMoved(newSym, containment, primaryNew)) {
          continue;
        }
        const breakdown = scoreSymbolPair(
          oldSym,
          newSym,
          config.lineage.weights,
          { crossFile: false, oldMaxLine, newMaxLine },
        );
        const isSplitCandidate =
          breakdown.score >= config.lineage.similarityThreshold ||
          (containment >= MIN_SPLIT_MERGE_CONTAINMENT &&
            jaccard >= MIN_SPLIT_MERGE_JACCARD);
        if (!isSplitCandidate) continue;

        let list = splitSourcesForNew.get(ni);
        if (!list) {
          list = [];
          splitSourcesForNew.set(ni, list);
        }
        list.push({
          oi,
          score: Math.max(breakdown.score, containment),
          containment,
          jaccard,
        });
      }
    }

    // Group eligible split targets by best source oi
    /** @type {Map<number, Array<{ ni: number, score: number, containment: number, jaccard: number }>>} */
    const splitTargetsByOld = new Map();
    for (const [ni, sources] of splitSourcesForNew) {
      sources.sort((a, b) => b.score - a.score || a.oi - b.oi);
      const best = sources[0];
      let list = splitTargetsByOld.get(best.oi);
      if (!list) {
        list = [];
        splitTargetsByOld.set(best.oi, list);
      }
      list.push({
        ni,
        score: best.score,
        containment: best.containment,
        jaccard: best.jaccard,
      });
    }

    for (const oi of Array.from(splitTargetsByOld.keys()).sort(
      (a, b) => a - b,
    )) {
      const targets = splitTargetsByOld.get(oi);
      if (!targets) continue;
      const existingPrimary = primaryByOld.get(oi);
      const oldSym = ctx.oldSymbols[oi];

      if (!existingPrimary && targets.length < 2) {
        // Need 2+ targets if old symbol wasn't already matched to a shrunk version
        continue;
      }
      if (
        !existingPrimary &&
        coverage(
          oldSym.tokenCount,
          targets.map((t) => ({
            tokens: ctx.newSymbols[t.ni].tokenCount,
            containment: t.containment,
          })),
        ) < MIN_SPLIT_MERGE_COVERAGE
      ) {
        continue;
      }

      targets.sort((a, b) => b.score - a.score || a.ni - b.ni);
      for (const target of targets) {
        ctx.newMatched[target.ni] = true;
      }

      if (!existingPrimary) {
        ctx.oldMatched[oi] = true;
        const [best, ...rest] = targets;
        const bestNew = ctx.newSymbols[best.ni];
        ctx.primaryMatches.push({
          oi,
          ni: best.ni,
          type: "split",
          score: best.score,
          reason: `split from ${oldSym.qualifiedName} into ${bestNew.qualifiedName} (containment ${best.containment.toFixed(2)}, body similarity ${best.jaccard.toFixed(2)})`,
          tier: 6,
        });
        for (const extra of rest) {
          const extraNew = ctx.newSymbols[extra.ni];
          ctx.extraEdges.push({
            oi,
            ni: extra.ni,
            type: "split",
            score: extra.score,
            reason: `split from ${oldSym.qualifiedName} into ${extraNew.qualifiedName} (containment ${extra.containment.toFixed(2)}, body similarity ${extra.jaccard.toFixed(2)})`,
          });
        }
      } else {
        if (existingPrimary.match.tier === 3) {
          existingPrimary.match.type = "split";
          existingPrimary.match.reason = `split from ${oldSym.qualifiedName}; ${existingPrimary.match.reason}`;
        }
        for (const extra of targets) {
          const extraNew = ctx.newSymbols[extra.ni];
          ctx.extraEdges.push({
            oi,
            ni: extra.ni,
            type: "split",
            score: extra.score,
            reason: `split from ${oldSym.qualifiedName} into ${extraNew.qualifiedName} (containment ${extra.containment.toFixed(2)}, body similarity ${extra.jaccard.toFixed(2)})`,
          });
        }
      }
    }

    // 6b. In-file merges: 2+ old symbols -> one new symbol (or deleted old absorbed into grown new)
    /** @type {Map<number, Array<{ ni: number, score: number, pairScore: number, containment: number, jaccard: number }>>} */
    const mergeTargetsForOld = new Map();
    for (let oi = 0; oi < ctx.oldSymbols.length; oi += 1) {
      if (ctx.oldMatched[oi]) continue;
      const oldSym = ctx.oldSymbols[oi];
      if (oldSym.tokenCount < MIN_SPLIT_MERGE_TOKENS) continue;

      for (let ni = 0; ni < ctx.newSymbols.length; ni += 1) {
        const newSym = ctx.newSymbols[ni];
        if (!kindsCompatibleForSplitMerge(oldSym.kind, newSym.kind)) continue;

        const existingPrimary = primaryByNew.get(ni);
        /** @type {ActiveSymbol|null} */
        let primaryOld = null;
        if (existingPrimary) {
          // Absorb: the target must have grown past its predecessor, and the
          // absorbed code must be new in it (contentMoved below). It need not
          // outgrow the absorbed symbol: inlining drops the helper's signature
          // and the call to it.
          primaryOld = ctx.oldSymbols[existingPrimary.match.oi];
          if (primaryOld.tokenCount >= newSym.tokenCount) continue;
          if (isNestedIn(oldSym, primaryOld)) continue;
        } else if (
          ctx.newMatched[ni] ||
          newSym.tokenCount <= oldSym.tokenCount
        ) {
          continue;
        }

        const { jaccard, containment } = estimateContainment(
          oldSym.sketch,
          oldSym.tokenCount,
          newSym.sketch,
          newSym.tokenCount,
        );
        if (primaryOld && !contentMoved(oldSym, containment, primaryOld)) {
          continue;
        }
        const breakdown = scoreSymbolPair(
          oldSym,
          newSym,
          config.lineage.weights,
          { crossFile: false, oldMaxLine, newMaxLine },
        );
        const isMergeCandidate =
          breakdown.score >= config.lineage.similarityThreshold ||
          (containment >= MIN_SPLIT_MERGE_CONTAINMENT &&
            jaccard >= MIN_SPLIT_MERGE_JACCARD);
        if (!isMergeCandidate) continue;

        let list = mergeTargetsForOld.get(oi);
        if (!list) {
          list = [];
          mergeTargetsForOld.set(oi, list);
        }
        list.push({
          ni,
          score: Math.max(breakdown.score, containment),
          pairScore: breakdown.score,
          containment,
          jaccard,
        });
      }
    }

    /** @type {Map<number, Array<{ oi: number, score: number, containment: number, jaccard: number }>>} */
    const mergeSourcesByNew = new Map();
    for (const [oi, targets] of mergeTargetsForOld) {
      // A small symbol's containment estimate saturates at 1.00 in every symbol
      // around it, so a tie is broken by the pair score (body, signature,
      // position, parent context) before the order of the targets.
      targets.sort(
        (a, b) => b.score - a.score || b.pairScore - a.pairScore || a.ni - b.ni,
      );
      const best = targets[0];
      let list = mergeSourcesByNew.get(best.ni);
      if (!list) {
        list = [];
        mergeSourcesByNew.set(best.ni, list);
      }
      list.push({
        oi,
        score: best.score,
        containment: best.containment,
        jaccard: best.jaccard,
      });
    }

    for (const ni of Array.from(mergeSourcesByNew.keys()).sort(
      (a, b) => a - b,
    )) {
      const sources = mergeSourcesByNew.get(ni);
      if (!sources) continue;
      const existingPrimary = primaryByNew.get(ni);
      const newSym = ctx.newSymbols[ni];

      if (!existingPrimary && sources.length < 2) {
        continue;
      }
      if (
        !existingPrimary &&
        coverage(
          newSym.tokenCount,
          sources.map((src) => ({
            tokens: ctx.oldSymbols[src.oi].tokenCount,
            containment: src.containment,
          })),
        ) < MIN_SPLIT_MERGE_COVERAGE
      ) {
        continue;
      }

      sources.sort((a, b) => b.score - a.score || a.oi - b.oi);
      for (const source of sources) {
        ctx.oldMatched[source.oi] = true;
      }

      if (!existingPrimary) {
        ctx.newMatched[ni] = true;
        const [best, ...rest] = sources;
        const bestOld = ctx.oldSymbols[best.oi];
        ctx.primaryMatches.push({
          oi: best.oi,
          ni,
          type: "merged",
          score: best.score,
          reason: `merged ${bestOld.qualifiedName} into ${newSym.qualifiedName} (containment ${best.containment.toFixed(2)}, body similarity ${best.jaccard.toFixed(2)})`,
          tier: 6,
        });
        for (const extra of rest) {
          const extraOld = ctx.oldSymbols[extra.oi];
          ctx.extraEdges.push({
            oi: extra.oi,
            ni,
            type: "merged",
            score: extra.score,
            reason: `merged ${extraOld.qualifiedName} into ${newSym.qualifiedName} (containment ${extra.containment.toFixed(2)}, body similarity ${extra.jaccard.toFixed(2)})`,
          });
        }
      } else {
        // The target absorbed other symbols: its own edge is a merge too, unless
        // it records a rename or move, which says more.
        if (
          existingPrimary.match.tier === 3 ||
          existingPrimary.match.type === "modified"
        ) {
          existingPrimary.match.type = "merged";
          existingPrimary.match.reason = `merged into ${newSym.qualifiedName}; ${existingPrimary.match.reason}`;
        }
        for (const extra of sources) {
          const extraOld = ctx.oldSymbols[extra.oi];
          ctx.extraEdges.push({
            oi: extra.oi,
            ni,
            type: "merged",
            score: extra.score,
            reason: `merged ${extraOld.qualifiedName} into ${newSym.qualifiedName} (containment ${extra.containment.toFixed(2)}, body similarity ${extra.jaccard.toFixed(2)})`,
          });
        }
      }
    }
  }

  // Phase 3: Cross-file Moves, Splits, and Merges (Tier 4 + cross-file Tier 6)
  /** @type {Array<{ fi: number, oi: number, sym: ActiveSymbol }>} */
  const crossOld = [];
  /** @type {Array<{ fi: number, ni: number, sym: SymbolSnapshot, path: string }>} */
  const crossNew = [];

  fileContexts.forEach((ctx, fi) => {
    if (!ctx.isCopy) {
      ctx.oldSymbols.forEach((sym, oi) => {
        if (!ctx.oldMatched[oi]) crossOld.push({ fi, oi, sym });
      });
    }
    ctx.newSymbols.forEach((sym, ni) => {
      if (!ctx.newMatched[ni]) {
        crossNew.push({ fi, ni, sym, path: ctx.newPath });
      }
    });
  });

  const hasCrossFilePairs =
    crossOld.length > 0 &&
    crossNew.length > 0 &&
    crossOld.some((o) => crossNew.some((n) => n.fi !== o.fi));

  /** @type {Array<{ oldFi: number, oi: number, newFi: number, ni: number, type: string, score: number, reason: string }>} */
  const crossPrimaryMatches = [];
  /** @type {Array<{ oldFi: number, oi: number, newFi: number, ni: number, type: string, score: number, reason: string }>} */
  const crossExtraEdges = [];
  /** @type {Set<string>} */
  const crossOldUsed = new Set();
  /** @type {Set<string>} */
  const crossNewUsed = new Set();

  if (hasCrossFilePairs) {
    // Tier 4a: Cross-file identical bodyHash
    /** @type {Map<string, number[]>} */
    const crossOldByBody = new Map();
    /** @type {Map<string, number[]>} */
    const crossNewByBody = new Map();

    crossOld.forEach((item, idx) => {
      if (!item.sym.bodyHash) return;
      let list = crossOldByBody.get(item.sym.bodyHash);
      if (!list) {
        list = [];
        crossOldByBody.set(item.sym.bodyHash, list);
      }
      list.push(idx);
    });
    crossNew.forEach((item, idx) => {
      if (!item.sym.bodyHash) return;
      let list = crossNewByBody.get(item.sym.bodyHash);
      if (!list) {
        list = [];
        crossNewByBody.set(item.sym.bodyHash, list);
      }
      list.push(idx);
    });

    for (const hash of Array.from(crossOldByBody.keys()).sort()) {
      const oldIndices = crossOldByBody.get(hash);
      const newIndices = crossNewByBody.get(hash);
      if (!oldIndices || !newIndices) continue;

      // Several deleted symbols with one identical body, and one new symbol with it in
      // another file: duplicated code consolidated (e.g. a method pulled up into a base
      // class). That is a merge of all of them, not a move of one plus deletions.
      if (newIndices.length === 1) {
        const nIdx = newIndices[0];
        const nItem = crossNew[nIdx];
        const sources = oldIndices
          .filter((oIdx) => crossOld[oIdx].fi !== nItem.fi)
          .filter((oIdx) => crossOld[oIdx].sym.kind === nItem.sym.kind)
          .sort(
            (x, y) =>
              crossOld[x].sym.path.localeCompare(crossOld[y].sym.path) ||
              crossOld[x].sym.startLine - crossOld[y].sym.startLine,
          );
        if (sources.length >= 2) {
          const nKey = `${nItem.fi}:${nItem.ni}`;
          crossNewUsed.add(nKey);
          fileContexts[nItem.fi].newMatched[nItem.ni] = true;
          sources.forEach((oIdx, k) => {
            const oItem = crossOld[oIdx];
            crossOldUsed.add(`${oItem.fi}:${oItem.oi}`);
            fileContexts[oItem.fi].oldMatched[oItem.oi] = true;
            const edge = {
              oldFi: oItem.fi,
              oi: oItem.oi,
              newFi: nItem.fi,
              ni: nItem.ni,
              type: "merged",
              score: 1,
              reason: `identical body hash in ${sources.length} symbols, merged ${oItem.sym.qualifiedName} (${oItem.sym.path}) into ${nItem.sym.qualifiedName} (${nItem.path})`,
            };
            if (k === 0) crossPrimaryMatches.push(edge);
            else crossExtraEdges.push(edge);
          });
          continue;
        }
      }

      /** @type {Array<{ oIdx: number, nIdx: number, sameKind: number, score: number }>} */
      const pairs = [];
      for (const oIdx of oldIndices) {
        for (const nIdx of newIndices) {
          const oItem = crossOld[oIdx];
          const nItem = crossNew[nIdx];
          if (oItem.fi === nItem.fi) continue;
          const breakdown = scoreSymbolPair(
            oItem.sym,
            nItem.sym,
            config.lineage.weights,
            { crossFile: true },
          );
          pairs.push({
            oIdx,
            nIdx,
            sameKind: oItem.sym.kind === nItem.sym.kind ? 1 : 0,
            score: breakdown.score,
          });
        }
      }
      pairs.sort(
        (a, b) =>
          b.sameKind - a.sameKind ||
          b.score - a.score ||
          a.oIdx - b.oIdx ||
          a.nIdx - b.nIdx,
      );
      for (const pair of pairs) {
        const oItem = crossOld[pair.oIdx];
        const nItem = crossNew[pair.nIdx];
        const oKey = `${oItem.fi}:${oItem.oi}`;
        const nKey = `${nItem.fi}:${nItem.ni}`;
        if (crossOldUsed.has(oKey) || crossNewUsed.has(nKey)) continue;
        crossOldUsed.add(oKey);
        crossNewUsed.add(nKey);
        fileContexts[oItem.fi].oldMatched[oItem.oi] = true;
        fileContexts[nItem.fi].newMatched[nItem.ni] = true;
        const renameNote =
          oItem.sym.qualifiedName !== nItem.sym.qualifiedName
            ? `, renamed ${oItem.sym.qualifiedName} -> ${nItem.sym.qualifiedName}`
            : "";
        crossPrimaryMatches.push({
          oldFi: oItem.fi,
          oi: oItem.oi,
          newFi: nItem.fi,
          ni: nItem.ni,
          type: "moved",
          score: 1,
          reason: `identical body hash, moved ${oItem.sym.path} -> ${nItem.path}${renameNote}`,
        });
      }
    }

    // Tier 4b: Cross-file similarity
    const remCrossOld = crossOld
      .filter((item) => !crossOldUsed.has(`${item.fi}:${item.oi}`))
      .map((item, idx) => ({ idx, sym: item.sym, item }));
    const remCrossNew = crossNew
      .filter((item) => !crossNewUsed.has(`${item.fi}:${item.ni}`))
      .map((item, idx) => ({ idx, sym: item.sym, item }));

    if (remCrossOld.length > 0 && remCrossNew.length > 0) {
      const tier4 = findSimilarityCandidates(
        remCrossOld.map(({ idx, sym }) => ({ idx, sym })),
        remCrossNew.map(({ idx, sym }) => ({ idx, sym })),
        config,
        { crossFile: true },
      );

      if (tier4.limitExceeded) {
        mutations.issues.push({
          commitOid: commit.oid,
          path: "(cross-file)",
          blobOid: null,
          kind: "candidate_limit_exceeded",
          detail: `Cross-file Tier 4 similarity skipped: ${tier4.potentialPairs} candidate pairs exceeds maxCandidatePairsPerFile (${config.limits.maxCandidatePairsPerFile})`,
        });
      } else {
        tier4.candidates.sort(
          (a, b) =>
            b.breakdown.score - a.breakdown.score ||
            a.oldIdx - b.oldIdx ||
            a.newIdx - b.newIdx,
        );
        for (const candidate of tier4.candidates) {
          const oEntry = remCrossOld[candidate.oldIdx].item;
          const nEntry = remCrossNew[candidate.newIdx].item;
          if (oEntry.fi === nEntry.fi) continue;
          const oKey = `${oEntry.fi}:${oEntry.oi}`;
          const nKey = `${nEntry.fi}:${nEntry.ni}`;
          if (crossOldUsed.has(oKey) || crossNewUsed.has(nKey)) continue;
          crossOldUsed.add(oKey);
          crossNewUsed.add(nKey);
          fileContexts[oEntry.fi].oldMatched[oEntry.oi] = true;
          fileContexts[nEntry.fi].newMatched[nEntry.ni] = true;
          const b = candidate.breakdown;
          const parts = [
            `body similarity ${b.bodySimilarity.toFixed(2)}`,
            `signature similarity ${b.signatureSimilarity.toFixed(2)}`,
            `moved ${oEntry.sym.path} -> ${nEntry.path}`,
          ];
          if (oEntry.sym.qualifiedName !== nEntry.sym.qualifiedName) {
            parts.push(
              `renamed ${oEntry.sym.qualifiedName} -> ${nEntry.sym.qualifiedName}`,
            );
          }
          crossPrimaryMatches.push({
            oldFi: oEntry.fi,
            oi: oEntry.oi,
            newFi: nEntry.fi,
            ni: nEntry.ni,
            type: "moved",
            score: b.score,
            reason: parts.join(", "),
          });
        }
      }
    }
  }

  // Tier 4c: name evidence for symbols rewritten too much for similarity.
  //   - Same name, other file: the only unmatched deleted symbol with a declared
  //     name and the only unmatched added one with it, in different files (a
  //     helper moved and rewritten; a leading `#` is ignored).
  //   - References switched: code that survives the commit (a matched pair)
  //     stopped using the deleted symbol's name and started using the added one's
  //     (a rename or move with a rewrite; callers were updated).
  // Each link must be the only candidate for both symbols.
  matchByNameEvidence({
    fileContexts,
    crossPrimaryMatches,
    loadBlob,
    weights: config.lineage.weights,
  });

  // Cross-file Split & Merge detection (bounded)
  const crossSplitCandidatesOld = [];
  for (let fi = 0; fi < fileContexts.length; fi += 1) {
    const ctx = fileContexts[fi];
    if (ctx.isCopy) continue;
    for (let oi = 0; oi < ctx.oldSymbols.length; oi += 1) {
      const oldSym = ctx.oldSymbols[oi];
      if (!ctx.oldMatched[oi]) {
        crossSplitCandidatesOld.push({
          fi,
          oi,
          sym: oldSym,
          isPrimary: false,
          successor: null,
        });
      } else {
        const primary = ctx.primaryMatches.find((m) => m.oi === oi);
        if (
          primary &&
          ctx.newSymbols[primary.ni].tokenCount < oldSym.tokenCount
        ) {
          crossSplitCandidatesOld.push({
            fi,
            oi,
            sym: oldSym,
            isPrimary: true,
            successor: ctx.newSymbols[primary.ni],
          });
        }
      }
    }
  }
  const crossSplitCandidatesNew = [];
  for (let fi = 0; fi < fileContexts.length; fi += 1) {
    const ctx = fileContexts[fi];
    for (let ni = 0; ni < ctx.newSymbols.length; ni += 1) {
      if (!ctx.newMatched[ni]) {
        const newSym = ctx.newSymbols[ni];
        if (newSym.tokenCount >= MIN_SPLIT_MERGE_TOKENS) {
          crossSplitCandidatesNew.push({
            fi,
            ni,
            sym: newSym,
            path: ctx.newPath,
          });
        }
      }
    }
  }

  if (
    crossSplitCandidatesOld.length * crossSplitCandidatesNew.length <=
    config.limits.maxCandidatePairsPerFile
  ) {
    /** @type {Map<string, Array<{ oldIdx: number, score: number, containment: number, jaccard: number }>>} */
    const sourcesByNewKey = new Map();
    for (const newItem of crossSplitCandidatesNew) {
      const newKey = `${newItem.fi}:${newItem.ni}`;
      for (
        let oldIdx = 0;
        oldIdx < crossSplitCandidatesOld.length;
        oldIdx += 1
      ) {
        const oldItem = crossSplitCandidatesOld[oldIdx];
        if (oldItem.fi === newItem.fi) continue;
        if (!kindsCompatibleForSplitMerge(oldItem.sym.kind, newItem.sym.kind)) {
          continue;
        }
        if (oldItem.sym.tokenCount <= newItem.sym.tokenCount) continue;

        const { jaccard, containment } = estimateContainment(
          newItem.sym.sketch,
          newItem.sym.tokenCount,
          oldItem.sym.sketch,
          oldItem.sym.tokenCount,
        );
        if (
          oldItem.successor &&
          !contentMoved(newItem.sym, containment, oldItem.successor)
        ) {
          continue;
        }
        if (
          containment >= MIN_SPLIT_MERGE_CONTAINMENT &&
          jaccard >= MIN_SPLIT_MERGE_JACCARD
        ) {
          let list = sourcesByNewKey.get(newKey);
          if (!list) {
            list = [];
            sourcesByNewKey.set(newKey, list);
          }
          list.push({ oldIdx, score: containment, containment, jaccard });
        }
      }
    }

    /** @type {Map<number, Array<{ fi: number, ni: number, path: string, score: number, containment: number, jaccard: number }>>} */
    const groupedByOldIdx = new Map();
    for (const newItem of crossSplitCandidatesNew) {
      const newKey = `${newItem.fi}:${newItem.ni}`;
      const sources = sourcesByNewKey.get(newKey);
      if (!sources || sources.length === 0) continue;
      sources.sort((a, b) => b.score - a.score || a.oldIdx - b.oldIdx);
      const best = sources[0];
      let list = groupedByOldIdx.get(best.oldIdx);
      if (!list) {
        list = [];
        groupedByOldIdx.set(best.oldIdx, list);
      }
      list.push({
        fi: newItem.fi,
        ni: newItem.ni,
        path: newItem.path,
        score: best.score,
        containment: best.containment,
        jaccard: best.jaccard,
      });
    }

    for (const oldIdx of Array.from(groupedByOldIdx.keys()).sort(
      (a, b) => a - b,
    )) {
      const oldItem = crossSplitCandidatesOld[oldIdx];
      const targets = groupedByOldIdx.get(oldIdx);
      if (!targets) continue;
      if (!oldItem.isPrimary && targets.length < 2) continue;
      if (
        !oldItem.isPrimary &&
        coverage(
          oldItem.sym.tokenCount,
          targets.map((t) => ({
            tokens: fileContexts[t.fi].newSymbols[t.ni].tokenCount,
            containment: t.containment,
          })),
        ) < MIN_SPLIT_MERGE_COVERAGE
      ) {
        continue;
      }

      targets.sort((a, b) => b.score - a.score || a.fi - b.fi || a.ni - b.ni);
      for (const target of targets) {
        fileContexts[target.fi].newMatched[target.ni] = true;
      }

      if (!oldItem.isPrimary) {
        fileContexts[oldItem.fi].oldMatched[oldItem.oi] = true;
        const [best, ...rest] = targets;
        const bestSym = fileContexts[best.fi].newSymbols[best.ni];
        crossPrimaryMatches.push({
          oldFi: oldItem.fi,
          oi: oldItem.oi,
          newFi: best.fi,
          ni: best.ni,
          type: "split",
          score: best.score,
          reason: `split from ${oldItem.sym.qualifiedName} (${oldItem.sym.path}) into ${bestSym.qualifiedName} (${best.path}) (containment ${best.containment.toFixed(2)}, body similarity ${best.jaccard.toFixed(2)})`,
        });
        for (const extra of rest) {
          const extraSym = fileContexts[extra.fi].newSymbols[extra.ni];
          crossExtraEdges.push({
            oldFi: oldItem.fi,
            oi: oldItem.oi,
            newFi: extra.fi,
            ni: extra.ni,
            type: "split",
            score: extra.score,
            reason: `split from ${oldItem.sym.qualifiedName} (${oldItem.sym.path}) into ${extraSym.qualifiedName} (${extra.path}) (containment ${extra.containment.toFixed(2)}, body similarity ${extra.jaccard.toFixed(2)})`,
          });
        }
      } else {
        for (const extra of targets) {
          const extraSym = fileContexts[extra.fi].newSymbols[extra.ni];
          crossExtraEdges.push({
            oldFi: oldItem.fi,
            oi: oldItem.oi,
            newFi: extra.fi,
            ni: extra.ni,
            type: "split",
            score: extra.score,
            reason: `split from ${oldItem.sym.qualifiedName} (${oldItem.sym.path}) into ${extraSym.qualifiedName} (${extra.path}) (containment ${extra.containment.toFixed(2)}, body similarity ${extra.jaccard.toFixed(2)})`,
          });
        }
      }
    }
  }

  // Cross-file Merge detection (bounded)
  const crossMergeOld = [];
  for (let fi = 0; fi < fileContexts.length; fi += 1) {
    const ctx = fileContexts[fi];
    if (ctx.isCopy) continue;
    for (let oi = 0; oi < ctx.oldSymbols.length; oi += 1) {
      if (!ctx.oldMatched[oi]) {
        const oldSym = ctx.oldSymbols[oi];
        if (oldSym.tokenCount >= MIN_SPLIT_MERGE_TOKENS) {
          crossMergeOld.push({ fi, oi, sym: oldSym });
        }
      }
    }
  }
  const crossMergeNew = [];
  for (let fi = 0; fi < fileContexts.length; fi += 1) {
    const ctx = fileContexts[fi];
    for (let ni = 0; ni < ctx.newSymbols.length; ni += 1) {
      const newSym = ctx.newSymbols[ni];
      if (!ctx.newMatched[ni]) {
        crossMergeNew.push({
          fi,
          ni,
          sym: newSym,
          path: ctx.newPath,
          isPrimary: false,
          predecessor: null,
        });
      } else {
        const primary = ctx.primaryMatches.find((m) => m.ni === ni);
        if (
          primary &&
          ctx.oldSymbols[primary.oi].tokenCount < newSym.tokenCount
        ) {
          crossMergeNew.push({
            fi,
            ni,
            sym: newSym,
            path: ctx.newPath,
            isPrimary: true,
            predecessor: ctx.oldSymbols[primary.oi],
          });
        }
      }
    }
  }

  if (
    crossMergeOld.length * crossMergeNew.length <=
    config.limits.maxCandidatePairsPerFile
  ) {
    /** @type {Map<string, Array<{ newIdx: number, score: number, containment: number, jaccard: number }>>} */
    const targetsByOldKey = new Map();
    for (const oldItem of crossMergeOld) {
      const oldKey = `${oldItem.fi}:${oldItem.oi}`;
      for (let newIdx = 0; newIdx < crossMergeNew.length; newIdx += 1) {
        const newItem = crossMergeNew[newIdx];
        if (oldItem.fi === newItem.fi) continue;
        if (!kindsCompatibleForSplitMerge(oldItem.sym.kind, newItem.sym.kind)) {
          continue;
        }
        if (newItem.sym.tokenCount <= oldItem.sym.tokenCount) continue;

        const { jaccard, containment } = estimateContainment(
          oldItem.sym.sketch,
          oldItem.sym.tokenCount,
          newItem.sym.sketch,
          newItem.sym.tokenCount,
        );
        if (
          newItem.predecessor &&
          !contentMoved(oldItem.sym, containment, newItem.predecessor)
        ) {
          continue;
        }
        if (
          containment >= MIN_SPLIT_MERGE_CONTAINMENT &&
          jaccard >= MIN_SPLIT_MERGE_JACCARD
        ) {
          let list = targetsByOldKey.get(oldKey);
          if (!list) {
            list = [];
            targetsByOldKey.set(oldKey, list);
          }
          list.push({ newIdx, score: containment, containment, jaccard });
        }
      }
    }

    /** @type {Map<number, Array<{ fi: number, oi: number, sym: ActiveSymbol, score: number, containment: number, jaccard: number }>>} */
    const groupedByNewIdx = new Map();
    for (const oldItem of crossMergeOld) {
      const oldKey = `${oldItem.fi}:${oldItem.oi}`;
      const targets = targetsByOldKey.get(oldKey);
      if (!targets || targets.length === 0) continue;
      targets.sort((a, b) => b.score - a.score || a.newIdx - b.newIdx);
      const best = targets[0];
      let list = groupedByNewIdx.get(best.newIdx);
      if (!list) {
        list = [];
        groupedByNewIdx.set(best.newIdx, list);
      }
      list.push({
        fi: oldItem.fi,
        oi: oldItem.oi,
        sym: oldItem.sym,
        score: best.score,
        containment: best.containment,
        jaccard: best.jaccard,
      });
    }

    for (const newIdx of Array.from(groupedByNewIdx.keys()).sort(
      (a, b) => a - b,
    )) {
      const newItem = crossMergeNew[newIdx];
      const sources = groupedByNewIdx.get(newIdx);
      if (!sources) continue;
      if (!newItem.isPrimary && sources.length < 2) continue;
      if (
        !newItem.isPrimary &&
        coverage(
          newItem.sym.tokenCount,
          sources.map((src) => ({
            tokens: src.sym.tokenCount,
            containment: src.containment,
          })),
        ) < MIN_SPLIT_MERGE_COVERAGE
      ) {
        continue;
      }

      sources.sort((a, b) => b.score - a.score || a.fi - b.fi || a.oi - b.oi);
      for (const source of sources) {
        fileContexts[source.fi].oldMatched[source.oi] = true;
      }

      if (!newItem.isPrimary) {
        fileContexts[newItem.fi].newMatched[newItem.ni] = true;
        const [best, ...rest] = sources;
        crossPrimaryMatches.push({
          oldFi: best.fi,
          oi: best.oi,
          newFi: newItem.fi,
          ni: newItem.ni,
          type: "merged",
          score: best.score,
          reason: `merged ${best.sym.qualifiedName} (${best.sym.path}) into ${newItem.sym.qualifiedName} (${newItem.path}) (containment ${best.containment.toFixed(2)}, body similarity ${best.jaccard.toFixed(2)})`,
        });
        for (const extra of rest) {
          crossExtraEdges.push({
            oldFi: extra.fi,
            oi: extra.oi,
            newFi: newItem.fi,
            ni: newItem.ni,
            type: "merged",
            score: extra.score,
            reason: `merged ${extra.sym.qualifiedName} (${extra.sym.path}) into ${newItem.sym.qualifiedName} (${newItem.path}) (containment ${extra.containment.toFixed(2)}, body similarity ${extra.jaccard.toFixed(2)})`,
          });
        }
      } else {
        // As for in-file absorbs: the grown target's own edge is a merge too,
        // unless it records a rename or move.
        const primary = fileContexts[newItem.fi].primaryMatches.find(
          (m) => m.ni === newItem.ni,
        );
        if (primary && (primary.tier === 3 || primary.type === "modified")) {
          primary.type = "merged";
          primary.reason = `merged into ${newItem.sym.qualifiedName}; ${primary.reason}`;
        }
        for (const extra of sources) {
          crossExtraEdges.push({
            oldFi: extra.fi,
            oi: extra.oi,
            newFi: newItem.fi,
            ni: newItem.ni,
            type: "merged",
            score: extra.score,
            reason: `merged ${extra.sym.qualifiedName} (${extra.sym.path}) into ${newItem.sym.qualifiedName} (${newItem.path}) (containment ${extra.containment.toFixed(2)}, body similarity ${extra.jaccard.toFixed(2)})`,
          });
        }
      }
    }
  }

  // Phase 4: Materialize deterministic symbol IDs, version IDs, edges, and currentState
  /** @type {Map<string, { symbolId: number, versionId: number }>} */
  const newNodeMaterialized = new Map();
  /** @type {Map<string, ActiveSymbol[]>} */
  const nextPathStates = new Map();

  /**
   * @param {number} fi
   * @param {number} ni
   * @param {number} symbolId
   * @param {number} versionId
   */
  const recordNewVersion = (fi, ni, symbolId, versionId) => {
    const ctx = fileContexts[fi];
    const newSym = ctx.newSymbols[ni];
    newNodeMaterialized.set(`${fi}:${ni}`, { symbolId, versionId });
    mutations.newVersions.push({
      id: versionId,
      symbolId,
      commitOid: commit.oid,
      commitSeq: commit.seq,
      path: ctx.newPath,
      qualifiedName: newSym.qualifiedName,
      kind: newSym.kind,
      startLine: newSym.startLine,
      endLine: newSym.endLine,
      signatureHash: newSym.signatureHash,
      bodyHash: newSym.bodyHash,
      normalizedHash: newSym.normalizedHash,
      bodyNormalizedHash: newSym.bodyNormalizedHash ?? null,
      exactTokenHash: newSym.exactTokenHash ?? null,
      alphaHash: newSym.alphaHash ?? null,
    });
    const active = {
      ...newSym,
      symbolId,
      versionId,
      path: ctx.newPath,
    };
    let list = nextPathStates.get(ctx.newPath);
    if (!list) {
      list = [];
      nextPathStates.set(ctx.newPath, list);
    }
    list.push(active);
    mutations.stateUpserts.push(stateRow(active));
  };

  // 4a. Per-file unchanged and primary matches
  fileContexts.forEach((ctx, fi) => {
    for (const pair of ctx.unchangedPairs) {
      const oldSym = ctx.oldSymbols[pair.oi];
      const newSym = ctx.newSymbols[pair.ni];
      const active = {
        ...newSym,
        symbolId: oldSym.symbolId,
        versionId: oldSym.versionId,
        path: ctx.newPath,
      };
      newNodeMaterialized.set(`${fi}:${pair.ni}`, {
        symbolId: oldSym.symbolId,
        versionId: oldSym.versionId,
      });
      let list = nextPathStates.get(ctx.newPath);
      if (!list) {
        list = [];
        nextPathStates.set(ctx.newPath, list);
      }
      list.push(active);
      if (
        oldSym.startLine !== newSym.startLine ||
        oldSym.endLine !== newSym.endLine
      ) {
        mutations.stateUpserts.push(stateRow(active));
      }
    }

    const sortedPrimaries = ctx.primaryMatches
      .slice()
      .sort((a, b) => a.ni - b.ni || a.oi - b.oi);
    for (const match of sortedPrimaries) {
      const oldSym = ctx.oldSymbols[match.oi];
      const versionId = allocIds.nextVersionId();
      const symbolId = ctx.isCopy ? allocIds.nextSymbolId() : oldSym.symbolId;
      if (ctx.isCopy) {
        mutations.newSymbols.push({
          id: symbolId,
          kind: ctx.newSymbols[match.ni].kind,
          firstCommitSeq: commit.seq,
        });
      }
      recordNewVersion(fi, match.ni, symbolId, versionId);
      mutations.newEdges.push({
        fromVersion: oldSym.versionId,
        toVersion: versionId,
        type: match.type,
        score: match.score,
        reason: match.reason,
      });
    }
  });

  // 4b. Cross-file primary matches
  crossPrimaryMatches.sort(
    (a, b) =>
      a.newFi - b.newFi || a.ni - b.ni || a.oldFi - b.oldFi || a.oi - b.oi,
  );
  for (const match of crossPrimaryMatches) {
    const oldSym = fileContexts[match.oldFi].oldSymbols[match.oi];
    const versionId = allocIds.nextVersionId();
    recordNewVersion(match.newFi, match.ni, oldSym.symbolId, versionId);
    mutations.newEdges.push({
      fromVersion: oldSym.versionId,
      toVersion: versionId,
      type: match.type,
      score: match.score,
      reason: match.reason,
    });
  }

  // 4c. Leftover added new symbols (need IDs before extra merge edges can reference them)
  fileContexts.forEach((ctx, fi) => {
    ctx.newSymbols.forEach((newSym, ni) => {
      const key = `${fi}:${ni}`;
      if (newNodeMaterialized.has(key)) return;
      const symbolId = allocIds.nextSymbolId();
      const versionId = allocIds.nextVersionId();
      mutations.newSymbols.push({
        id: symbolId,
        kind: newSym.kind,
        firstCommitSeq: commit.seq,
      });
      recordNewVersion(fi, ni, symbolId, versionId);
    });
  });

  // 4d. Extra split and merge edges (both in-file and cross-file)
  const allExtras = [
    ...fileContexts.flatMap((ctx, fi) =>
      ctx.extraEdges.map((edge) => ({
        oldFi: fi,
        oi: edge.oi,
        newFi: fi,
        ni: edge.ni,
        type: edge.type,
        score: edge.score,
        reason: edge.reason,
      })),
    ),
    ...crossExtraEdges,
  ];
  allExtras.sort(
    (a, b) =>
      a.newFi - b.newFi ||
      a.ni - b.ni ||
      a.oldFi - b.oldFi ||
      a.oi - b.oi ||
      a.type.localeCompare(b.type),
  );

  /** @type {Set<number>} */
  const closedByMerge = new Set();
  for (const extra of allExtras) {
    const oldSym = fileContexts[extra.oldFi].oldSymbols[extra.oi];
    const target = newNodeMaterialized.get(`${extra.newFi}:${extra.ni}`);
    if (!target) continue;
    mutations.newEdges.push({
      fromVersion: oldSym.versionId,
      toVersion: target.versionId,
      type: extra.type,
      score: extra.score,
      reason: extra.reason,
    });
    if (extra.type === "merged" && !closedByMerge.has(oldSym.symbolId)) {
      closedByMerge.add(oldSym.symbolId);
      mutations.closedSymbols.push({
        symbolId: oldSym.symbolId,
        lastCommitSeq: commit.seq,
      });
      mutations.stateDeletes.push(oldSym.symbolId);
    }
  }

  // 4e. Leftover deleted old symbols
  fileContexts.forEach((ctx) => {
    if (ctx.isCopy) return;
    ctx.oldSymbols.forEach((oldSym, oi) => {
      if (ctx.oldMatched[oi]) return;
      mutations.closedSymbols.push({
        symbolId: oldSym.symbolId,
        lastCommitSeq: commit.seq,
      });
      mutations.stateDeletes.push(oldSym.symbolId);
    });
  });

  // 4f. Update currentState atomically for this commit
  for (const oldPath of consumedOldPaths) {
    currentState.delete(oldPath);
  }
  for (const [path, syms] of preservedPaths) {
    currentState.set(path, syms);
  }
  for (const [path, syms] of nextPathStates) {
    syms.sort(compareSnapshots);
    currentState.set(path, syms);
  }

  return mutations;
}
