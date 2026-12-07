import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { database, SETTINGS_DIR } from "./dirsql.js";

export const SETTINGS_FILE = "state.json";

export const settings = async (root: string): Promise<Record<string, unknown>> => {
  const rows = await database(root).query("SELECT key, value FROM settings");
  return Object.fromEntries(rows.map(({ key, value }) => [key as string, JSON.parse(value as string)]));
};

// Listed before they are ever set, so the settings popover can show them (#1084). Stored ones come first.
export const DEFAULTS: Record<string, unknown> = { "auto-pickup": false };

export const listSettings = async (root: string): Promise<Record<string, unknown>> => {
  const stored = await settings(root);
  return { ...stored, ...Object.fromEntries(Object.entries(DEFAULTS).filter(([key]) => !(key in stored))) };
};

export const readSetting = async <T>(root: string, key: string, fallback: T): Promise<T> => {
  const all = await settings(root);
  return key in all ? (all[key] as T) : fallback;
};

// From the file itself: the instance may not have seen a write this process just made.
const stored = (root: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(root, SETTINGS_DIR, SETTINGS_FILE), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export const writeSetting = async (root: string, key: string, value: unknown): Promise<void> => {
  const all = { ...stored(root), [key]: value };
  await mkdir(path.join(root, SETTINGS_DIR), { recursive: true });
  await writeFile(path.join(root, SETTINGS_DIR, SETTINGS_FILE), `${JSON.stringify(all, null, 2)}\n`);
};

// What Kevin types in the pane: `80` or `true` keep their type, anything that isn't JSON is text.
export const parseValue = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};
