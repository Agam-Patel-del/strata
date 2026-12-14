// @ts-check

import {
  FixtureRepoBuilder,
  runFixtureGit,
} from "../fixtures/build-lineage-fixtures.js";

/**
 * @typedef {object} GroundTruthTransition
 * @property {{ commitOid: string, path: string, qualifiedName: string }} from
 * @property {{ commitOid: string, path: string, qualifiedName: string }} to
 * @property {"modified"|"renamed"|"moved"|"split"|"merged"} type
 */

/**
 * @typedef {object} GroundTruthNonLink
 * @property {{ commitOid: string, path: string, qualifiedName: string }} from
 * @property {{ commitOid: string, path: string, qualifiedName: string }} to
 */

/**
 * Build small-lib: utility library with edits, reformats, renames, cross-file moves, splits, merges, delete-and-readd.
 * @param {string} repoPath
 */
export function buildSmallLibRepo(repoPath) {
  const b = new FixtureRepoBuilder(repoPath);
  /** @type {GroundTruthTransition[]} */
  const transitions = [];
  /** @type {GroundTruthNonLink[]} */
  const nonLinks = [];

  // C1: Initial library modules
  b.write(
    "src/math.js",
    [
      "export function clampValue(value, min, max) {",
      "  if (value < min) return min;",
      "  if (value > max) return max;",
      "  return value;",
      "}",
      "",
      "export function roundTo(value, decimals) {",
      "  const factor = 10 ** decimals;",
      "  const scaled = value * factor;",
      "  return Math.round(scaled) / factor;",
      "}",
      "",
      "export function lerp(start, end, t) {",
      "  const clamped = clampValue(t, 0, 1);",
      "  return start + (end - start) * clamped;",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/strings.js",
    [
      "export function slugify(input) {",
      "  const trimmed = String(input).trim().toLowerCase();",
      "  const dashed = trimmed.replace(/[^a-z0-9]+/g, '-');",
      "  return dashed.replace(/^-+|-+$/g, '');",
      "}",
      "",
      "export function truncateText(text, maxLength) {",
      "  if (text.length <= maxLength) return text;",
      "  const sliced = text.slice(0, Math.max(0, maxLength - 3));",
      "  return `${sliced}...`;",
      "}",
      "",
      "export function titleCase(input) {",
      "  const words = String(input).trim().split(/\\s+/);",
      "  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');",
      "}",
    ].join("\n") + "\n",
  );
  const c1 = b.commit("init math and strings");

  // C2: Behavioral edit + formatting-only edit + in-file rename (Tier 2 identical body + Tier 3 similar)
  b.write(
    "src/math.js",
    [
      "export function clampNumber(value, min, max) {",
      "  if (value < min) return min;",
      "  if (value > max) return max;",
      "  return value;",
      "}",
      "",
      "export function roundDecimal(val, places) {",
      "  // round to specified decimal places",
      "  const mult = 10 ** places;",
      "  const adjusted = val * mult;",
      "  return Math.round(adjusted) / mult;",
      "}",
      "",
      "export function lerp(start, end, t) {",
      "  if (!Number.isFinite(t)) return start;",
      "  const clamped = clampNumber(t, 0, 1);",
      "  return start + (end - start) * clamped;",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/strings.js",
    [
      "// string helpers",
      "export function slugify(rawText) {",
      "  const cleaned = String(rawText).trim().toLowerCase();",
      "  const dashed = cleaned.replace(/[^a-z0-9]+/g, '-');",
      "  return dashed.replace(/^-+|-+$/g, '');",
      "}",
      "",
      "export function shortenText(text, maxLength, suffix = '...') {",
      "  if (text.length <= maxLength) return text;",
      "  const cut = text.slice(0, Math.max(0, maxLength - suffix.length));",
      "  return `${cut}${suffix}`;",
      "}",
      "",
      "export function titleCase(input) {",
      "  const words = String(input).trim().split(/\\s+/);",
      "  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');",
      "}",
    ].join("\n") + "\n",
  );
  const c2 = b.commit("rename math and string functions");
  transitions.push(
    {
      from: { commitOid: c1, path: "src/math.js", qualifiedName: "clampValue" },
      to: { commitOid: c2, path: "src/math.js", qualifiedName: "clampNumber" },
      type: "renamed",
    },
    {
      from: { commitOid: c1, path: "src/math.js", qualifiedName: "roundTo" },
      to: { commitOid: c2, path: "src/math.js", qualifiedName: "roundDecimal" },
      type: "renamed",
    },
    {
      from: { commitOid: c1, path: "src/math.js", qualifiedName: "lerp" },
      to: { commitOid: c2, path: "src/math.js", qualifiedName: "lerp" },
      type: "modified",
    },
    {
      from: { commitOid: c1, path: "src/strings.js", qualifiedName: "slugify" },
      to: { commitOid: c2, path: "src/strings.js", qualifiedName: "slugify" },
      type: "modified",
    },
    {
      from: {
        commitOid: c1,
        path: "src/strings.js",
        qualifiedName: "truncateText",
      },
      to: {
        commitOid: c2,
        path: "src/strings.js",
        qualifiedName: "shortenText",
      },
      type: "renamed",
    },
  );

  // C3: Cross-file move of titleCase + slugify into src/formatting.js, plus add validate.js
  b.write(
    "src/strings.js",
    [
      "export function shortenText(text, maxLength, suffix = '...') {",
      "  if (text.length <= maxLength) return text;",
      "  const cut = text.slice(0, Math.max(0, maxLength - suffix.length));",
      "  return `${cut}${suffix}`;",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/formatting.js",
    [
      "export function slugify(rawText) {",
      "  const cleaned = String(rawText).trim().toLowerCase();",
      "  const dashed = cleaned.replace(/[^a-z0-9]+/g, '-');",
      "  return dashed.replace(/^-+|-+$/g, '');",
      "}",
      "",
      "export function toTitleCase(input) {",
      "  const words = String(input).trim().split(/\\s+/);",
      "  const mapped = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());",
      "  return mapped.join(' ');",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/validate.js",
    [
      "export function validatePayload(payload, rules) {",
      "  if (!payload || typeof payload !== 'object') {",
      "    throw new Error('Invalid payload object');",
      "  }",
      "  const missing = [];",
      "  for (const field of rules.required ?? []) {",
      "    if (payload[field] === undefined || payload[field] === null || payload[field] === '') {",
      "      missing.push(field);",
      "    }",
      "  }",
      "  if (missing.length > 0) {",
      "    return { ok: false, errors: missing.map((f) => `Missing ${f}`) };",
      "  }",
      "  const warnings = [];",
      "  for (const [key, maxLen] of Object.entries(rules.maxLengths ?? {})) {",
      "    const val = payload[key];",
      "    if (typeof val === 'string' && val.length > maxLen) {",
      "      warnings.push(`${key} exceeds ${maxLen}`);",
      "    }",
      "  }",
      "  return { ok: warnings.length === 0, errors: warnings };",
      "}",
    ].join("\n") + "\n",
  );
  const c3 = b.commit("move formatting helpers and add validatePayload");
  transitions.push(
    {
      from: { commitOid: c2, path: "src/strings.js", qualifiedName: "slugify" },
      to: {
        commitOid: c3,
        path: "src/formatting.js",
        qualifiedName: "slugify",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c1,
        path: "src/strings.js",
        qualifiedName: "titleCase",
      },
      to: {
        commitOid: c3,
        path: "src/formatting.js",
        qualifiedName: "toTitleCase",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c1,
        path: "src/strings.js",
        qualifiedName: "<anon@titleCase:1>",
      },
      to: {
        commitOid: c3,
        path: "src/formatting.js",
        qualifiedName: "<anon@toTitleCase.mapped:1>",
      },
      type: "moved",
    },
  );

  // C4: File rename src/math.js -> src/numeric/math.js + split validatePayload
  b.remove("src/math.js");
  b.write(
    "src/numeric/math.js",
    [
      "export function clampNumber(value, min, max) {",
      "  if (value < min) return min;",
      "  if (value > max) return max;",
      "  return value;",
      "}",
      "",
      "export function roundDecimal(val, places) {",
      "  // round to specified decimal places",
      "  const mult = 10 ** places;",
      "  const adjusted = val * mult;",
      "  return Math.round(adjusted) / mult;",
      "}",
      "",
      "export function lerp(start, end, t) {",
      "  if (!Number.isFinite(t)) return start;",
      "  const clamped = clampNumber(t, 0, 1);",
      "  return start + (end - start) * clamped;",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/validate.js",
    [
      "export function checkRequiredFields(payload, required) {",
      "  if (!payload || typeof payload !== 'object') {",
      "    throw new Error('Invalid payload object');",
      "  }",
      "  const missing = [];",
      "  for (const field of required ?? []) {",
      "    if (payload[field] === undefined || payload[field] === null || payload[field] === '') {",
      "      missing.push(field);",
      "    }",
      "  }",
      "  return missing.map((f) => `Missing ${f}`);",
      "}",
      "",
      "export function checkMaxLengths(payload, maxLengths) {",
      "  const warnings = [];",
      "  for (const [key, maxLen] of Object.entries(maxLengths ?? {})) {",
      "    const val = payload[key];",
      "    if (typeof val === 'string' && val.length > maxLen) {",
      "      warnings.push(`${key} exceeds ${maxLen}`);",
      "    }",
      "  }",
      "  return warnings;",
      "}",
    ].join("\n") + "\n",
  );
  const c4 = b.commit("relocate math module and split validatePayload");
  transitions.push(
    {
      from: {
        commitOid: c2,
        path: "src/math.js",
        qualifiedName: "clampNumber",
      },
      to: {
        commitOid: c4,
        path: "src/numeric/math.js",
        qualifiedName: "clampNumber",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c2,
        path: "src/math.js",
        qualifiedName: "roundDecimal",
      },
      to: {
        commitOid: c4,
        path: "src/numeric/math.js",
        qualifiedName: "roundDecimal",
      },
      type: "moved",
    },
    {
      from: { commitOid: c2, path: "src/math.js", qualifiedName: "lerp" },
      to: {
        commitOid: c4,
        path: "src/numeric/math.js",
        qualifiedName: "lerp",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c3,
        path: "src/validate.js",
        qualifiedName: "validatePayload",
      },
      to: {
        commitOid: c4,
        path: "src/validate.js",
        qualifiedName: "checkRequiredFields",
      },
      type: "split",
    },
    {
      from: {
        commitOid: c3,
        path: "src/validate.js",
        qualifiedName: "<anon@validatePayload:1>",
      },
      to: {
        commitOid: c4,
        path: "src/validate.js",
        qualifiedName: "<anon@checkRequiredFields:1>",
      },
      // Anonymous: only its parent was renamed, so the edge is not a rename.
      type: "modified",
    },
    {
      from: {
        commitOid: c3,
        path: "src/validate.js",
        qualifiedName: "validatePayload",
      },
      to: {
        commitOid: c4,
        path: "src/validate.js",
        qualifiedName: "checkMaxLengths",
      },
      type: "split",
    },
  );

  // C5: Delete shortenText + add two helper functions for later merge + re-add shortenText in C6
  b.write(
    "src/strings.js",
    [
      "export function parseLeftTag(line) {",
      "  const cleaned = line.trim();",
      "  if (!cleaned.startsWith('[')) return null;",
      "  const closeIdx = cleaned.indexOf(']');",
      "  if (closeIdx === -1) return null;",
      "  return cleaned.slice(1, closeIdx).trim();",
      "}",
      "",
      "export function parseRightValue(line) {",
      "  const cleaned = line.trim();",
      "  const eqIdx = cleaned.indexOf('=');",
      "  if (eqIdx === -1) return '';",
      "  return cleaned.slice(eqIdx + 1).trim();",
      "}",
    ].join("\n") + "\n",
  );
  const c5 = b.commit("remove shortenText and add tag parsers");

  // C6: Merge parseLeftTag + parseRightValue -> parseTaggedLine, re-add shortenText, edit clampNumber
  b.write(
    "src/strings.js",
    [
      "export function parseTaggedLine(line) {",
      "  const cleaned = line.trim();",
      "  if (!cleaned.startsWith('[')) return null;",
      "  const closeIdx = cleaned.indexOf(']');",
      "  if (closeIdx === -1) return null;",
      "  const tag = cleaned.slice(1, closeIdx).trim();",
      "  const eqIdx = cleaned.indexOf('=', closeIdx);",
      "  const value = eqIdx === -1 ? '' : cleaned.slice(eqIdx + 1).trim();",
      "  return { tag, value };",
      "}",
      "",
      "export function shortenText(text, maxLength, suffix = '...') {",
      "  if (text.length <= maxLength) return text;",
      "  const cut = text.slice(0, Math.max(0, maxLength - suffix.length));",
      "  return `${cut}${suffix}`;",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/numeric/math.js",
    [
      "export function clampNumber(value, min, max) {",
      "  if (!Number.isFinite(value)) return min;",
      "  if (value < min) return min;",
      "  if (value > max) return max;",
      "  return value;",
      "}",
      "",
      "export function roundDecimal(val, places) {",
      "  // round to specified decimal places",
      "  const mult = 10 ** places;",
      "  const adjusted = val * mult;",
      "  return Math.round(adjusted) / mult;",
      "}",
      "",
      "export function lerp(start, end, t) {",
      "  if (!Number.isFinite(t)) return start;",
      "  const clamped = clampNumber(t, 0, 1);",
      "  return start + (end - start) * clamped;",
      "}",
    ].join("\n") + "\n",
  );
  const c6 = b.commit(
    "merge tag parsers, re-add shortenText, guard clampNumber",
  );
  transitions.push(
    {
      from: {
        commitOid: c5,
        path: "src/strings.js",
        qualifiedName: "parseLeftTag",
      },
      to: {
        commitOid: c6,
        path: "src/strings.js",
        qualifiedName: "parseTaggedLine",
      },
      type: "merged",
    },
    {
      from: {
        commitOid: c5,
        path: "src/strings.js",
        qualifiedName: "parseRightValue",
      },
      to: {
        commitOid: c6,
        path: "src/strings.js",
        qualifiedName: "parseTaggedLine",
      },
      type: "merged",
    },
    {
      from: {
        commitOid: c4,
        path: "src/numeric/math.js",
        qualifiedName: "clampNumber",
      },
      to: {
        commitOid: c6,
        path: "src/numeric/math.js",
        qualifiedName: "clampNumber",
      },
      type: "modified",
    },
  );
  nonLinks.push({
    from: {
      commitOid: c2,
      path: "src/strings.js",
      qualifiedName: "shortenText",
    },
    to: {
      commitOid: c6,
      path: "src/strings.js",
      qualifiedName: "shortenText",
    },
  });

  // C7: Cross-file extract split from checkRequiredFields -> normalizeRequiredList in src/rules.js,
  // and move checkMaxLengths to src/rules.js
  b.write(
    "src/validate.js",
    [
      "import { normalizeRequiredList } from './rules.js';",
      "",
      "export function checkRequiredFields(payload, required) {",
      "  if (!payload || typeof payload !== 'object') {",
      "    throw new Error('Invalid payload object');",
      "  }",
      "  const missing = normalizeRequiredList(payload, required);",
      "  return missing.map((f) => `Missing ${f}`);",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/rules.js",
    [
      "export function normalizeRequiredList(payload, required) {",
      "  const missing = [];",
      "  for (const field of required ?? []) {",
      "    if (payload[field] === undefined || payload[field] === null || payload[field] === '') {",
      "      missing.push(field);",
      "    }",
      "  }",
      "  return missing;",
      "}",
      "",
      "export function checkMaxLengths(payload, maxLengths) {",
      "  const warnings = [];",
      "  for (const [key, maxLen] of Object.entries(maxLengths ?? {})) {",
      "    const val = payload[key];",
      "    if (typeof val === 'string' && val.length > maxLen) {",
      "      warnings.push(`${key} exceeds ${maxLen}`);",
      "    }",
      "  }",
      "  return warnings;",
      "}",
    ].join("\n") + "\n",
  );
  const c7 = b.commit("extract rules module from validate.js");
  transitions.push(
    {
      from: {
        commitOid: c4,
        path: "src/validate.js",
        qualifiedName: "checkRequiredFields",
      },
      to: {
        commitOid: c7,
        path: "src/validate.js",
        qualifiedName: "checkRequiredFields",
      },
      type: "modified",
    },
    {
      from: {
        commitOid: c4,
        path: "src/validate.js",
        qualifiedName: "checkRequiredFields",
      },
      to: {
        commitOid: c7,
        path: "src/rules.js",
        qualifiedName: "normalizeRequiredList",
      },
      type: "split",
    },
    {
      from: {
        commitOid: c4,
        path: "src/validate.js",
        qualifiedName: "checkMaxLengths",
      },
      to: {
        commitOid: c7,
        path: "src/rules.js",
        qualifiedName: "checkMaxLengths",
      },
      type: "moved",
    },
  );

  return { name: "small-lib", headOid: c7, transitions, nonLinks };
}

/**
 * Build mid-app: layered service application with classes, methods, cross-file service splits,
 * absorb merges, and a non-fast-forward merge commit.
 * @param {string} repoPath
 */
export function buildMidAppRepo(repoPath) {
  const b = new FixtureRepoBuilder(repoPath);
  /** @type {GroundTruthTransition[]} */
  const transitions = [];
  /** @type {GroundTruthNonLink[]} */
  const nonLinks = [];

  // C1: User service + auth helper
  b.write(
    "src/services/user-service.js",
    [
      "export class UserService {",
      "  constructor(repo) {",
      "    this.repo = repo;",
      "  }",
      "",
      "  findUser(id) {",
      "    if (!id) return null;",
      "    const record = this.repo.getById(id);",
      "    if (!record) return null;",
      "    return { id: record.id, email: record.email, active: Boolean(record.active) };",
      "  }",
      "",
      "  createUser(input) {",
      "    const email = String(input.email ?? '').trim().toLowerCase();",
      "    if (!email.includes('@')) throw new Error('Invalid email');",
      "    const name = String(input.name ?? '').trim();",
      "    if (name.length < 2) throw new Error('Name too short');",
      "    return this.repo.insert({ email, name, active: true });",
      "  }",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/auth/token.js",
    [
      "export function signPayload(payload, secret) {",
      "  const body = JSON.stringify(payload);",
      "  const tag = `${secret}:${body.length}`;",
      "  return `${Buffer.from(body).toString('base64')}.${tag}`;",
      "}",
      "",
      "export function verifyToken(token, secret) {",
      "  const parts = String(token).split('.');",
      "  if (parts.length !== 2) return null;",
      "  const decoded = Buffer.from(parts[0], 'base64').toString('utf8');",
      "  if (parts[1] !== `${secret}:${decoded.length}`) return null;",
      "  return JSON.parse(decoded);",
      "}",
    ].join("\n") + "\n",
  );
  const c1 = b.commit("initial user service and auth");

  // C2: Method rename findUser -> getUserById + signature edit on createUser + format signPayload
  b.write(
    "src/services/user-service.js",
    [
      "export class UserService {",
      "  constructor(repo) {",
      "    this.repo = repo;",
      "  }",
      "",
      "  getUserById(id) {",
      "    if (!id) return null;",
      "    const record = this.repo.getById(id);",
      "    if (!record) return null;",
      "    return { id: record.id, email: record.email, active: Boolean(record.active), role: record.role ?? 'member' };",
      "  }",
      "",
      "  createUser(input, defaultRole = 'member') {",
      "    const email = String(input.email ?? '').trim().toLowerCase();",
      "    if (!email.includes('@')) throw new Error('Invalid email');",
      "    const name = String(input.name ?? '').trim();",
      "    if (name.length < 2) throw new Error('Name too short');",
      "    return this.repo.insert({ email, name, role: defaultRole, active: true });",
      "  }",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/auth/token.js",
    [
      "// Token helpers",
      "export function signPayload(data, key) {",
      "  const raw = JSON.stringify(data);",
      "  const digest = `${key}:${raw.length}`;",
      "  return `${Buffer.from(raw).toString('base64')}.${digest}`;",
      "}",
      "",
      "export function verifyToken(token, secret) {",
      "  const parts = String(token).split('.');",
      "  if (parts.length !== 2) return null;",
      "  const decoded = Buffer.from(parts[0], 'base64').toString('utf8');",
      "  if (parts[1] !== `${secret}:${decoded.length}`) return null;",
      "  return JSON.parse(decoded);",
      "}",
    ].join("\n") + "\n",
  );
  const c2 = b.commit(
    "rename getUserById, extend createUser, format signPayload",
  );
  transitions.push(
    {
      from: {
        commitOid: c1,
        path: "src/services/user-service.js",
        qualifiedName: "UserService",
      },
      to: {
        commitOid: c2,
        path: "src/services/user-service.js",
        qualifiedName: "UserService",
      },
      type: "modified",
    },
    {
      from: {
        commitOid: c1,
        path: "src/services/user-service.js",
        qualifiedName: "UserService.findUser",
      },
      to: {
        commitOid: c2,
        path: "src/services/user-service.js",
        qualifiedName: "UserService.getUserById",
      },
      type: "renamed",
    },
    {
      from: {
        commitOid: c1,
        path: "src/services/user-service.js",
        qualifiedName: "UserService.createUser",
      },
      to: {
        commitOid: c2,
        path: "src/services/user-service.js",
        qualifiedName: "UserService.createUser",
      },
      type: "modified",
    },
    {
      from: {
        commitOid: c1,
        path: "src/auth/token.js",
        qualifiedName: "signPayload",
      },
      to: {
        commitOid: c2,
        path: "src/auth/token.js",
        qualifiedName: "signPayload",
      },
      type: "modified",
    },
  );

  // C3: File rename src/auth/token.js -> src/security/jwt.js + rename signPayload -> encodeToken
  b.remove("src/auth/token.js");
  b.write(
    "src/security/jwt.js",
    [
      "// Token helpers",
      "export function encodeToken(data, key) {",
      "  const raw = JSON.stringify(data);",
      "  const digest = `${key}:${raw.length}`;",
      "  return `${Buffer.from(raw).toString('base64')}.${digest}`;",
      "}",
      "",
      "export function verifyToken(token, secret) {",
      "  const parts = String(token).split('.');",
      "  if (parts.length !== 2) return null;",
      "  const decoded = Buffer.from(parts[0], 'base64').toString('utf8');",
      "  if (parts[1] !== `${secret}:${decoded.length}`) return null;",
      "  return JSON.parse(decoded);",
      "}",
    ].join("\n") + "\n",
  );
  const c3 = b.commit("move token module to src/security/jwt.js");
  transitions.push(
    {
      from: {
        commitOid: c2,
        path: "src/auth/token.js",
        qualifiedName: "signPayload",
      },
      to: {
        commitOid: c3,
        path: "src/security/jwt.js",
        qualifiedName: "encodeToken",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c1,
        path: "src/auth/token.js",
        qualifiedName: "verifyToken",
      },
      to: {
        commitOid: c3,
        path: "src/security/jwt.js",
        qualifiedName: "verifyToken",
      },
      type: "moved",
    },
  );

  // C4: Add request sanitizer & handler for later absorb merge, plus feature branch merge
  b.write(
    "src/http/handler.js",
    [
      "export function sanitizeHeaders(headers) {",
      "  const clean = {};",
      "  for (const [k, v] of Object.entries(headers ?? {})) {",
      "    const lower = k.toLowerCase().trim();",
      "    if (lower && v !== undefined) clean[lower] = String(v).trim();",
      "  }",
      "  return clean;",
      "}",
      "",
      "export function handleRequest(req, service) {",
      "  const headers = sanitizeHeaders(req.headers);",
      "  const userId = headers['x-user-id'];",
      "  if (!userId) return { status: 401, body: null };",
      "  const user = service.getUserById(userId);",
      "  return user ? { status: 200, body: user } : { status: 404, body: null };",
      "}",
    ].join("\n") + "\n",
  );
  const c4 = b.commit("add http request handler");

  // C5: Absorb merge sanitizeHeaders into handleRequest + move UserService to src/domain/user-service.js
  b.remove("src/services/user-service.js");
  b.write(
    "src/domain/user-service.js",
    [
      "export class UserService {",
      "  constructor(repo) {",
      "    this.repo = repo;",
      "  }",
      "",
      "  getUserById(id) {",
      "    if (!id) return null;",
      "    const record = this.repo.getById(id);",
      "    if (!record) return null;",
      "    return { id: record.id, email: record.email, active: Boolean(record.active), role: record.role ?? 'member' };",
      "  }",
      "",
      "  createUser(input, defaultRole = 'member') {",
      "    const email = String(input.email ?? '').trim().toLowerCase();",
      "    if (!email.includes('@')) throw new Error('Invalid email');",
      "    const name = String(input.name ?? '').trim();",
      "    if (name.length < 2) throw new Error('Name too short');",
      "    return this.repo.insert({ email, name, role: defaultRole, active: true });",
      "  }",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/http/handler.js",
    [
      "export function handleRequest(req, service) {",
      "  const clean = {};",
      "  for (const [k, v] of Object.entries(req.headers ?? {})) {",
      "    const lower = k.toLowerCase().trim();",
      "    if (lower && v !== undefined) clean[lower] = String(v).trim();",
      "  }",
      "  const userId = clean['x-user-id'];",
      "  if (!userId) return { status: 401, body: null };",
      "  const user = service.getUserById(userId);",
      "  return user ? { status: 200, body: user } : { status: 404, body: null };",
      "}",
    ].join("\n") + "\n",
  );
  const c5 = b.commit("absorb sanitizeHeaders and relocate UserService");
  transitions.push(
    {
      from: {
        commitOid: c2,
        path: "src/services/user-service.js",
        qualifiedName: "UserService",
      },
      to: {
        commitOid: c5,
        path: "src/domain/user-service.js",
        qualifiedName: "UserService",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c1,
        path: "src/services/user-service.js",
        qualifiedName: "UserService.constructor",
      },
      to: {
        commitOid: c5,
        path: "src/domain/user-service.js",
        qualifiedName: "UserService.constructor",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c2,
        path: "src/services/user-service.js",
        qualifiedName: "UserService.getUserById",
      },
      to: {
        commitOid: c5,
        path: "src/domain/user-service.js",
        qualifiedName: "UserService.getUserById",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c2,
        path: "src/services/user-service.js",
        qualifiedName: "UserService.createUser",
      },
      to: {
        commitOid: c5,
        path: "src/domain/user-service.js",
        qualifiedName: "UserService.createUser",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c4,
        path: "src/http/handler.js",
        qualifiedName: "handleRequest",
      },
      to: {
        commitOid: c5,
        path: "src/http/handler.js",
        qualifiedName: "handleRequest",
      },
      // Absorb merge: the caller is one of the merge's sources (LABELING.md).
      type: "merged",
    },
    {
      from: {
        commitOid: c4,
        path: "src/http/handler.js",
        qualifiedName: "sanitizeHeaders",
      },
      to: {
        commitOid: c5,
        path: "src/http/handler.js",
        qualifiedName: "handleRequest",
      },
      type: "merged",
    },
  );

  // C6 (branch + merge): Rename encodeToken -> mintJwt on feature branch, merge --no-ff
  runFixtureGit(repoPath, ["checkout", "-q", "-b", "jwt-rename"]);
  b.write(
    "src/security/jwt.js",
    [
      "// Token helpers",
      "export function mintJwt(data, key) {",
      "  const raw = JSON.stringify(data);",
      "  const digest = `${key}:${raw.length}`;",
      "  return `${Buffer.from(raw).toString('base64')}.${digest}`;",
      "}",
      "",
      "export function verifyToken(token, secret) {",
      "  const parts = String(token).split('.');",
      "  if (parts.length !== 2) return null;",
      "  const decoded = Buffer.from(parts[0], 'base64').toString('utf8');",
      "  if (parts[1] !== `${secret}:${decoded.length}`) return null;",
      "  return JSON.parse(decoded);",
      "}",
    ].join("\n") + "\n",
  );
  b.commit("rename encodeToken to mintJwt");
  runFixtureGit(repoPath, ["checkout", "-q", "main"]);
  b.write(
    "src/http/status.js",
    "export function healthCheck() {\n  return { ok: true };\n}\n",
  );
  const c6Main = b.commit("add healthCheck");
  b.tick += 60;
  const mergeDate = `${b.tick} +0000`;
  runFixtureGit(
    repoPath,
    ["merge", "--no-ff", "-q", "-m", "merge jwt rename", "jwt-rename"],
    { GIT_AUTHOR_DATE: mergeDate, GIT_COMMITTER_DATE: mergeDate },
  );
  const c7 = runFixtureGit(repoPath, ["rev-parse", "HEAD"]);
  transitions.push({
    from: {
      commitOid: c3,
      path: "src/security/jwt.js",
      qualifiedName: "encodeToken",
    },
    to: {
      commitOid: c7,
      path: "src/security/jwt.js",
      qualifiedName: "mintJwt",
    },
    type: "renamed",
  });

  // Delete healthCheck then re-add it in C9
  b.remove("src/http/status.js");
  b.commit("remove healthCheck");
  b.write(
    "src/http/status.js",
    "export function healthCheck() {\n  return { ok: true };\n}\n",
  );
  const c9 = b.commit("restore healthCheck");
  nonLinks.push({
    from: {
      commitOid: c6Main,
      path: "src/http/status.js",
      qualifiedName: "healthCheck",
    },
    to: {
      commitOid: c9,
      path: "src/http/status.js",
      qualifiedName: "healthCheck",
    },
  });

  return { name: "mid-app", headOid: c9, transitions, nonLinks };
}

/**
 * Build ts-refactor: TypeScript modules with typed methods, arrow bindings, cross-file moves,
 * splits, merges, and renames.
 * @param {string} repoPath
 */
export function buildTsRefactorRepo(repoPath) {
  const b = new FixtureRepoBuilder(repoPath);
  /** @type {GroundTruthTransition[]} */
  const transitions = [];
  /** @type {GroundTruthNonLink[]} */
  const nonLinks = [];

  // C1
  b.write(
    "src/cache.ts",
    [
      "export interface CacheEntry<T> {",
      "  value: T;",
      "  expiresAt: number;",
      "}",
      "",
      "export class MemoryCache<T> {",
      "  private store = new Map<string, CacheEntry<T>>();",
      "",
      "  getValue(key: string, now: number): T | undefined {",
      "    const entry = this.store.get(key);",
      "    if (!entry) return undefined;",
      "    if (entry.expiresAt <= now) {",
      "      this.store.delete(key);",
      "      return undefined;",
      "    }",
      "    return entry.value;",
      "  }",
      "",
      "  setValue(key: string, value: T, ttlMs: number, now: number): void {",
      "    if (ttlMs <= 0) {",
      "      this.store.delete(key);",
      "      return;",
      "    }",
      "    this.store.set(key, { value, expiresAt: now + ttlMs });",
      "  }",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/query.ts",
    [
      "export const buildFilter = (term: string, fields: string[]): string => {",
      "  const clean = term.trim().toLowerCase();",
      "  if (!clean) return '';",
      "  return fields.map((f) => `${f}:${clean}`).join(' OR ');",
      "};",
      "",
      "export function parseFilterQuery(raw: string): Array<{ field: string; value: string }> {",
      "  const parts = raw.split(' OR ').map((p) => p.trim()).filter(Boolean);",
      "  const clauses: Array<{ field: string; value: string }> = [];",
      "  for (const part of parts) {",
      "    const idx = part.indexOf(':');",
      "    if (idx > 0) {",
      "      clauses.push({ field: part.slice(0, idx), value: part.slice(idx + 1) });",
      "    }",
      "  }",
      "  return clauses;",
      "}",
    ].join("\n") + "\n",
  );
  const c1 = b.commit("init cache and query ts modules");

  // C2: Rename methods + edit arrow function + move buildFilter to src/filter-builder.ts
  b.write(
    "src/cache.ts",
    [
      "export interface CacheEntry<T> {",
      "  value: T;",
      "  expiresAt: number;",
      "}",
      "",
      "export class MemoryCache<T> {",
      "  private store = new Map<string, CacheEntry<T>>();",
      "",
      "  readItem(key: string, now: number): T | undefined {",
      "    const entry = this.store.get(key);",
      "    if (!entry) return undefined;",
      "    if (entry.expiresAt <= now) {",
      "      this.store.delete(key);",
      "      return undefined;",
      "    }",
      "    return entry.value;",
      "  }",
      "",
      "  writeItem(key: string, value: T, ttlMs: number, now: number): void {",
      "    if (ttlMs <= 0) {",
      "      this.store.delete(key);",
      "      return;",
      "    }",
      "    this.store.set(key, { value, expiresAt: now + ttlMs });",
      "  }",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/query.ts",
    [
      "export function parseFilterQuery(raw: string): Array<{ field: string; value: string }> {",
      "  const parts = raw.split(' OR ').map((p) => p.trim()).filter(Boolean);",
      "  const clauses: Array<{ field: string; value: string }> = [];",
      "  for (const part of parts) {",
      "    const idx = part.indexOf(':');",
      "    if (idx > 0) {",
      "      clauses.push({ field: part.slice(0, idx), value: part.slice(idx + 1) });",
      "    }",
      "  }",
      "  return clauses;",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/filter-builder.ts",
    [
      "export const formatFilter = (term: string, fields: string[]): string => {",
      "  const clean = term.trim().toLowerCase();",
      "  if (!clean) return '';",
      "  return fields.map((f) => `${f}:${clean}`).join(' OR ');",
      "};",
    ].join("\n") + "\n",
  );
  const c2 = b.commit("rename cache methods and extract filter-builder");
  transitions.push(
    {
      from: {
        commitOid: c1,
        path: "src/cache.ts",
        qualifiedName: "MemoryCache",
      },
      to: {
        commitOid: c2,
        path: "src/cache.ts",
        qualifiedName: "MemoryCache",
      },
      type: "modified",
    },
    {
      from: {
        commitOid: c1,
        path: "src/cache.ts",
        qualifiedName: "MemoryCache.getValue",
      },
      to: {
        commitOid: c2,
        path: "src/cache.ts",
        qualifiedName: "MemoryCache.readItem",
      },
      type: "renamed",
    },
    {
      from: {
        commitOid: c1,
        path: "src/cache.ts",
        qualifiedName: "MemoryCache.setValue",
      },
      to: {
        commitOid: c2,
        path: "src/cache.ts",
        qualifiedName: "MemoryCache.writeItem",
      },
      type: "renamed",
    },
    {
      from: {
        commitOid: c1,
        path: "src/query.ts",
        qualifiedName: "buildFilter",
      },
      to: {
        commitOid: c2,
        path: "src/filter-builder.ts",
        qualifiedName: "formatFilter",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c1,
        path: "src/query.ts",
        qualifiedName: "<anon@buildFilter:1>",
      },
      to: {
        commitOid: c2,
        path: "src/filter-builder.ts",
        qualifiedName: "<anon@formatFilter:1>",
      },
      type: "moved",
    },
  );

  // C3: File rename src/query.ts -> src/search/parser.ts + behavioral edit
  b.remove("src/query.ts");
  b.write(
    "src/search/parser.ts",
    [
      "export function parseFilterQuery(raw: string): Array<{ field: string; value: string }> {",
      "  const parts = raw.split(' OR ').map((p) => p.trim()).filter(Boolean);",
      "  const clauses: Array<{ field: string; value: string }> = [];",
      "  for (const part of parts) {",
      "    const idx = part.indexOf(':');",
      "    if (idx > 0 && idx < part.length - 1) {",
      "      clauses.push({ field: part.slice(0, idx), value: part.slice(idx + 1) });",
      "    }",
      "  }",
      "  return clauses;",
      "}",
    ].join("\n") + "\n",
  );
  const c3 = b.commit("move query parser under src/search");
  transitions.push(
    {
      from: {
        commitOid: c1,
        path: "src/query.ts",
        qualifiedName: "parseFilterQuery",
      },
      to: {
        commitOid: c3,
        path: "src/search/parser.ts",
        qualifiedName: "parseFilterQuery",
      },
      type: "moved",
    },
    {
      from: {
        commitOid: c1,
        path: "src/query.ts",
        qualifiedName: "<anon@parseFilterQuery.parts:1>",
      },
      to: {
        commitOid: c3,
        path: "src/search/parser.ts",
        qualifiedName: "<anon@parseFilterQuery.parts:1>",
      },
      type: "moved",
    },
  );

  // C4: Add engine.ts with a big function to split in C5
  b.write(
    "src/engine.ts",
    [
      "export function evaluateRules(input: Record<string, unknown>, minScore: number): { accepted: boolean; score: number } {",
      "  let score = 0;",
      "  if (typeof input.title === 'string' && input.title.trim().length >= 3) {",
      "    score += 20;",
      "  }",
      "  if (typeof input.body === 'string' && input.body.trim().length >= 20) {",
      "    score += 30;",
      "  }",
      "  if (Array.isArray(input.tags) && input.tags.length > 0) {",
      "    score += Math.min(25, input.tags.length * 5);",
      "  }",
      "  if (input.verified === true) {",
      "    score += 25;",
      "  }",
      "  return { accepted: score >= minScore, score };",
      "}",
    ].join("\n") + "\n",
  );
  const c4 = b.commit("add rule evaluator");

  // C5: Split evaluateRules into scoreContent + scoreTrust
  b.write(
    "src/engine.ts",
    [
      "export function scoreContent(input: Record<string, unknown>): number {",
      "  let score = 0;",
      "  if (typeof input.title === 'string' && input.title.trim().length >= 3) {",
      "    score += 20;",
      "  }",
      "  if (typeof input.body === 'string' && input.body.trim().length >= 20) {",
      "    score += 30;",
      "  }",
      "  return score;",
      "}",
      "",
      "export function scoreTrust(input: Record<string, unknown>): number {",
      "  let score = 0;",
      "  if (Array.isArray(input.tags) && input.tags.length > 0) {",
      "    score += Math.min(25, input.tags.length * 5);",
      "  }",
      "  if (input.verified === true) {",
      "    score += 25;",
      "  }",
      "  return score;",
      "}",
    ].join("\n") + "\n",
  );
  const c5 = b.commit("split evaluateRules into scoreContent and scoreTrust");
  transitions.push(
    {
      from: {
        commitOid: c4,
        path: "src/engine.ts",
        qualifiedName: "evaluateRules",
      },
      to: {
        commitOid: c5,
        path: "src/engine.ts",
        qualifiedName: "scoreContent",
      },
      type: "split",
    },
    {
      from: {
        commitOid: c4,
        path: "src/engine.ts",
        qualifiedName: "evaluateRules",
      },
      to: {
        commitOid: c5,
        path: "src/engine.ts",
        qualifiedName: "scoreTrust",
      },
      type: "split",
    },
  );

  // C6: Merge scoreContent + scoreTrust back into computeDocumentScore, and reformat MemoryCache.readItem
  b.write(
    "src/engine.ts",
    [
      "export function computeDocumentScore(input: Record<string, unknown>): number {",
      "  let total = 0;",
      "  if (typeof input.title === 'string' && input.title.trim().length >= 3) {",
      "    total += 20;",
      "  }",
      "  if (typeof input.body === 'string' && input.body.trim().length >= 20) {",
      "    total += 30;",
      "  }",
      "  if (Array.isArray(input.tags) && input.tags.length > 0) {",
      "    total += Math.min(25, input.tags.length * 5);",
      "  }",
      "  if (input.verified === true) {",
      "    total += 25;",
      "  }",
      "  return total;",
      "}",
    ].join("\n") + "\n",
  );
  b.write(
    "src/cache.ts",
    [
      "export interface CacheEntry<T> {",
      "  value: T;",
      "  expiresAt: number;",
      "}",
      "",
      "export class MemoryCache<T> {",
      "  private store = new Map<string, CacheEntry<T>>();",
      "",
      "  readItem(cacheKey: string, currentMs: number): T | undefined {",
      "    // return undefined on expiration",
      "    const found = this.store.get(cacheKey);",
      "    if (!found) return undefined;",
      "    if (found.expiresAt <= currentMs) {",
      "      this.store.delete(cacheKey);",
      "      return undefined;",
      "    }",
      "    return found.value;",
      "  }",
      "",
      "  writeItem(key: string, value: T, ttlMs: number, now: number): void {",
      "    if (ttlMs <= 0) {",
      "      this.store.delete(key);",
      "      return;",
      "    }",
      "    this.store.set(key, { value, expiresAt: now + ttlMs });",
      "  }",
      "}",
    ].join("\n") + "\n",
  );
  const c6 = b.commit("merge scoring functions and reformat readItem");
  transitions.push(
    {
      from: {
        commitOid: c5,
        path: "src/engine.ts",
        qualifiedName: "scoreContent",
      },
      to: {
        commitOid: c6,
        path: "src/engine.ts",
        qualifiedName: "computeDocumentScore",
      },
      type: "merged",
    },
    {
      from: {
        commitOid: c5,
        path: "src/engine.ts",
        qualifiedName: "scoreTrust",
      },
      to: {
        commitOid: c6,
        path: "src/engine.ts",
        qualifiedName: "computeDocumentScore",
      },
      type: "merged",
    },
    {
      from: {
        commitOid: c2,
        path: "src/cache.ts",
        qualifiedName: "MemoryCache",
      },
      to: {
        commitOid: c6,
        path: "src/cache.ts",
        qualifiedName: "MemoryCache",
      },
      type: "modified",
    },
    {
      from: {
        commitOid: c2,
        path: "src/cache.ts",
        qualifiedName: "MemoryCache.readItem",
      },
      to: {
        commitOid: c6,
        path: "src/cache.ts",
        qualifiedName: "MemoryCache.readItem",
      },
      type: "modified",
    },
  );

  return { name: "ts-refactor", headOid: c6, transitions, nonLinks };
}

/**
 * Build modular-core: larger multi-module codebase (~70 transitions) covering
 * edits, reformats, renames, cross-file moves, file renames, splits, merges, and delete-and-readd.
 * @param {string} repoPath
 */
export function buildModularCoreRepo(repoPath) {
  const b = new FixtureRepoBuilder(repoPath);
  /** @type {GroundTruthTransition[]} */
  const transitions = [];
  /** @type {GroundTruthNonLink[]} */
  const nonLinks = [];

  const moduleCount = 8;
  /** @type {string[]} */
  const c1Files = [];

  // C1: 8 modules, 3 substantial functions each = 24 symbols
  for (let m = 0; m < moduleCount; m += 1) {
    const path = `src/mod-${m}/handlers.js`;
    c1Files.push(path);
    b.write(
      path,
      [
        `export function validateInput${m}(payload, limit) {`,
        `  if (!payload || typeof payload !== 'object') return false;`,
        `  const count = Number(payload.count ?? ${m});`,
        `  if (!Number.isFinite(count) || count < 0) return false;`,
        `  return count <= limit + ${m};`,
        `}`,
        ``,
        `export function transformRecord${m}(record, scale) {`,
        `  const base = Number(record.value ?? 0) + ${m + 1};`,
        `  const adjusted = base * scale;`,
        `  const label = String(record.label ?? 'item-${m}').trim();`,
        `  return { id: record.id, label, score: Math.round(adjusted * 100) / 100 };`,
        `}`,
        ``,
        `export function summarizeBatch${m}(items) {`,
        `  let total = 0;`,
        `  let active = 0;`,
        `  for (const item of items) {",`,
        `    total += Number(item.score ?? 0) + ${m};`,
        `    if (item.active) active += 1;`,
        `  }`,
        `  return { total, active, moduleIndex: ${m} };`,
        `}`,
      ]
        .join("\n")
        .replace('items) {",', "items) {") + "\n",
    );
  }
  const c1 = b.commit("init 8 handler modules");

  // C2: In-file rename (validateInput -> checkInput) + behavioral edit (transformRecord) + reformat (summarizeBatch)
  for (let m = 0; m < moduleCount; m += 1) {
    b.write(
      `src/mod-${m}/handlers.js`,
      [
        `export function checkInput${m}(payload, limit) {`,
        `  if (!payload || typeof payload !== 'object') return false;`,
        `  const count = Number(payload.count ?? ${m});`,
        `  if (!Number.isFinite(count) || count < 0) return false;`,
        `  return count <= limit + ${m};`,
        `}`,
        ``,
        `export function transformRecord${m}(record, scale) {`,
        `  if (!record) return null;`,
        `  const base = Number(record.value ?? 0) + ${m + 1};`,
        `  const adjusted = base * scale;`,
        `  const label = String(record.label ?? 'item-${m}').trim();`,
        `  return { id: record.id, label, score: Math.round(adjusted * 100) / 100 };`,
        `}`,
        ``,
        `export function summarizeBatch${m}(entries) {`,
        `  // summarize active items`,
        `  let sum = 0;`,
        `  let count = 0;`,
        `  for (const entry of entries) {`,
        `    sum += Number(entry.score ?? 0) + ${m};`,
        `    if (entry.active) count += 1;`,
        `  }`,
        `  return { total: sum, active: count, moduleIndex: ${m} };`,
        `}`,
      ].join("\n") + "\n",
    );
  }
  const c2 = b.commit(
    "rename validators, guard transforms, reformat summaries",
  );
  for (let m = 0; m < moduleCount; m += 1) {
    const path = `src/mod-${m}/handlers.js`;
    transitions.push(
      {
        from: { commitOid: c1, path, qualifiedName: `validateInput${m}` },
        to: { commitOid: c2, path, qualifiedName: `checkInput${m}` },
        type: "renamed",
      },
      {
        from: { commitOid: c1, path, qualifiedName: `transformRecord${m}` },
        to: { commitOid: c2, path, qualifiedName: `transformRecord${m}` },
        type: "modified",
      },
      {
        from: { commitOid: c1, path, qualifiedName: `summarizeBatch${m}` },
        to: { commitOid: c2, path, qualifiedName: `summarizeBatch${m}` },
        type: "modified",
      },
    );
  }

  // C3: Cross-file move of checkInput{m} to src/mod-{m}/validators.js (no whole-file rename)
  for (let m = 0; m < moduleCount; m += 1) {
    b.write(
      `src/mod-${m}/handlers.js`,
      [
        `export function transformRecord${m}(record, scale) {`,
        `  if (!record) return null;`,
        `  const base = Number(record.value ?? 0) + ${m + 1};`,
        `  const adjusted = base * scale;`,
        `  const label = String(record.label ?? 'item-${m}').trim();`,
        `  return { id: record.id, label, score: Math.round(adjusted * 100) / 100 };`,
        `}`,
        ``,
        `export function summarizeBatch${m}(entries) {`,
        `  // summarize active items`,
        `  let sum = 0;`,
        `  let count = 0;`,
        `  for (const entry of entries) {`,
        `    sum += Number(entry.score ?? 0) + ${m};`,
        `    if (entry.active) count += 1;`,
        `  }`,
        `  return { total: sum, active: count, moduleIndex: ${m} };`,
        `}`,
      ].join("\n") + "\n",
    );
    b.write(
      `src/mod-${m}/validators.js`,
      [
        `export function checkInput${m}(payload, limit) {`,
        `  if (!payload || typeof payload !== 'object') return false;`,
        `  const count = Number(payload.count ?? ${m});`,
        `  if (!Number.isFinite(count) || count < 0) return false;`,
        `  return count <= limit + ${m};`,
        `}`,
      ].join("\n") + "\n",
    );
  }
  const c3 = b.commit("move validators into separate module files");
  for (let m = 0; m < moduleCount; m += 1) {
    transitions.push({
      from: {
        commitOid: c2,
        path: `src/mod-${m}/handlers.js`,
        qualifiedName: `checkInput${m}`,
      },
      to: {
        commitOid: c3,
        path: `src/mod-${m}/validators.js`,
        qualifiedName: `checkInput${m}`,
      },
      type: "moved",
    });
  }

  // C4: File rename src/mod-{m}/validators.js -> src/validators/mod-{m}.js + small edit
  for (let m = 0; m < moduleCount; m += 1) {
    b.remove(`src/mod-${m}/validators.js`);
    b.write(
      `src/validators/mod-${m}.js`,
      [
        `export function checkInput${m}(payload, limit) {`,
        `  if (!payload || typeof payload !== 'object') return false;`,
        `  const count = Number(payload.count ?? ${m});`,
        `  if (!Number.isFinite(count) || count < 0) return false;`,
        `  if (limit <= 0) return false;`,
        `  return count <= limit + ${m};`,
        `}`,
      ].join("\n") + "\n",
    );
  }
  const c4 = b.commit("move validator files under src/validators");
  for (let m = 0; m < moduleCount; m += 1) {
    transitions.push({
      from: {
        commitOid: c3,
        path: `src/mod-${m}/validators.js`,
        qualifiedName: `checkInput${m}`,
      },
      to: {
        commitOid: c4,
        path: `src/validators/mod-${m}.js`,
        qualifiedName: `checkInput${m}`,
      },
      type: "moved",
    });
  }

  // C5: Split first 4 summarizeBatch into splitSum + splitCount, and delete+readd last 2 validators
  for (let m = 0; m < 4; m += 1) {
    b.write(
      `src/mod-${m}/handlers.js`,
      [
        `export function transformRecord${m}(record, scale) {`,
        `  if (!record) return null;`,
        `  const base = Number(record.value ?? 0) + ${m + 1};`,
        `  const adjusted = base * scale;`,
        `  const label = String(record.label ?? 'item-${m}').trim();`,
        `  return { id: record.id, label, score: Math.round(adjusted * 100) / 100 };`,
        `}`,
        ``,
        `export function sumScores${m}(entries) {`,
        `  let sum = 0;`,
        `  for (const entry of entries) {`,
        `    sum += Number(entry.score ?? 0) + ${m};`,
        `  }`,
        `  return { total: sum, moduleIndex: ${m} };`,
        `}`,
        ``,
        `export function countActive${m}(entries) {`,
        `  let count = 0;`,
        `  for (const entry of entries) {`,
        `    if (entry.active) count += 1;`,
        `  }`,
        `  return { active: count, moduleIndex: ${m} };`,
        `}`,
      ].join("\n") + "\n",
    );
  }
  for (let m = 6; m < 8; m += 1) {
    b.remove(`src/validators/mod-${m}.js`);
  }
  const c5 = b.commit("split first 4 summaries and remove validators 6-7");
  for (let m = 0; m < 4; m += 1) {
    const path = `src/mod-${m}/handlers.js`;
    transitions.push(
      {
        from: { commitOid: c2, path, qualifiedName: `summarizeBatch${m}` },
        to: { commitOid: c5, path, qualifiedName: `sumScores${m}` },
        type: "split",
      },
      {
        from: { commitOid: c2, path, qualifiedName: `summarizeBatch${m}` },
        to: { commitOid: c5, path, qualifiedName: `countActive${m}` },
        type: "split",
      },
    );
  }

  // C6: Merge first 4 sumScores + countActive back into summarizeBatch, re-add validators 6-7
  for (let m = 0; m < 4; m += 1) {
    b.write(
      `src/mod-${m}/handlers.js`,
      [
        `export function transformRecord${m}(record, scale) {`,
        `  if (!record) return null;`,
        `  const base = Number(record.value ?? 0) + ${m + 1};`,
        `  const adjusted = base * scale;`,
        `  const label = String(record.label ?? 'item-${m}').trim();`,
        `  return { id: record.id, label, score: Math.round(adjusted * 100) / 100 };`,
        `}`,
        ``,
        `export function summarizeBatch${m}(entries) {`,
        `  let sum = 0;`,
        `  let count = 0;`,
        `  for (const entry of entries) {`,
        `    sum += Number(entry.score ?? 0) + ${m};`,
        `    if (entry.active) count += 1;`,
        `  }`,
        `  return { total: sum, active: count, moduleIndex: ${m} };`,
        `}`,
      ].join("\n") + "\n",
    );
  }
  for (let m = 6; m < 8; m += 1) {
    b.write(
      `src/validators/mod-${m}.js`,
      [
        `export function checkInput${m}(payload, limit) {`,
        `  if (!payload || typeof payload !== 'object') return false;`,
        `  const count = Number(payload.count ?? ${m});`,
        `  if (!Number.isFinite(count) || count < 0) return false;`,
        `  if (limit <= 0) return false;`,
        `  return count <= limit + ${m};`,
        `}`,
      ].join("\n") + "\n",
    );
  }
  const c6 = b.commit("merge summary functions and re-add validators 6-7");
  for (let m = 0; m < 4; m += 1) {
    const path = `src/mod-${m}/handlers.js`;
    transitions.push(
      {
        from: { commitOid: c5, path, qualifiedName: `sumScores${m}` },
        to: { commitOid: c6, path, qualifiedName: `summarizeBatch${m}` },
        type: "merged",
      },
      {
        from: { commitOid: c5, path, qualifiedName: `countActive${m}` },
        to: { commitOid: c6, path, qualifiedName: `summarizeBatch${m}` },
        type: "merged",
      },
    );
  }
  for (let m = 6; m < 8; m += 1) {
    nonLinks.push({
      from: {
        commitOid: c4,
        path: `src/validators/mod-${m}.js`,
        qualifiedName: `checkInput${m}`,
      },
      to: {
        commitOid: c6,
        path: `src/validators/mod-${m}.js`,
        qualifiedName: `checkInput${m}`,
      },
    });
  }

  // C7: Cross-file move of transformRecord0..7 into src/transforms/record-{m}.js with rename to normalizeRecord{m}
  for (let m = 0; m < moduleCount; m += 1) {
    if (m < 4) {
      b.write(
        `src/mod-${m}/handlers.js`,
        [
          `export function summarizeBatch${m}(entries) {`,
          `  let sum = 0;`,
          `  let count = 0;`,
          `  for (const entry of entries) {`,
          `    sum += Number(entry.score ?? 0) + ${m};`,
          `    if (entry.active) count += 1;`,
          `  }`,
          `  return { total: sum, active: count, moduleIndex: ${m} };`,
          `}`,
        ].join("\n") + "\n",
      );
    } else {
      b.write(
        `src/mod-${m}/handlers.js`,
        [
          `export function summarizeBatch${m}(entries) {`,
          `  // summarize active items`,
          `  let sum = 0;`,
          `  let count = 0;`,
          `  for (const entry of entries) {`,
          `    sum += Number(entry.score ?? 0) + ${m};`,
          `    if (entry.active) count += 1;`,
          `  }`,
          `  return { total: sum, active: count, moduleIndex: ${m} };`,
          `}`,
        ].join("\n") + "\n",
      );
    }
    b.write(
      `src/transforms/record-${m}.js`,
      [
        `export function normalizeRecord${m}(record, scale) {`,
        `  if (!record) return null;`,
        `  const base = Number(record.value ?? 0) + ${m + 1};`,
        `  const adjusted = base * scale;`,
        `  const label = String(record.label ?? 'item-${m}').trim();`,
        `  return { id: record.id, label, score: Math.round(adjusted * 100) / 100 };`,
        `}`,
      ].join("\n") + "\n",
    );
  }
  const c7 = b.commit("move transform functions to src/transforms");
  for (let m = 0; m < moduleCount; m += 1) {
    transitions.push({
      from: {
        commitOid: c2,
        path: `src/mod-${m}/handlers.js`,
        qualifiedName: `transformRecord${m}`,
      },
      to: {
        commitOid: c7,
        path: `src/transforms/record-${m}.js`,
        qualifiedName: `normalizeRecord${m}`,
      },
      type: "moved",
    });
  }

  return { name: "modular-core", headOid: c7, transitions, nonLinks };
}
