import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { DirSQL } from "dirsql";

// Per-checkout settings, kept apart from actions (#959). The folder is gitignored, so they have no history.
export const SETTINGS_DIR = ".twilightfactory";
export const SETTINGS_FILE = "state.json";

export const settings = async (root: string): Promise<Record<string, unknown>> => {
  const dir = path.join(root, SETTINGS_DIR);
  if (!existsSync(dir)) { return {}; }
  const db = new DirSQL({
    root: dir,
    tables: [
      {
        name: "settings",
        ddl: "CREATE TABLE settings (key TEXT, value TEXT)",
        glob: SETTINGS_FILE,
        onFile: file => {
          const parsed: unknown = JSON.parse(readFileSync(path.resolve(dir, file), "utf8"));
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { return []; }
          return Object.entries(parsed).map(([key, value]) => ({ key, value: JSON.stringify(value) }));
        },
      },
    ],
  });
  try {
    const rows = await db.query("SELECT key, value FROM settings");
    return Object.fromEntries(rows.map(({ key, value }) => [key as string, JSON.parse(value as string)]));
  } finally {
    db.close();
  }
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

export const writeSetting = async (root: string, key: string, value: unknown): Promise<void> => {
  const all = { ...(await settings(root)), [key]: value };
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
