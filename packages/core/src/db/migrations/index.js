// @ts-check

import { up as initialSchema } from "./001-initial-schema.js";

/**
 * @typedef {{ version: number, name: string, up: (db: import("better-sqlite3").Database) => void }} Migration
 */

/** @type {Migration[]} */
export const migrations = [
  { version: 1, name: "initial-schema", up: initialSchema },
];
