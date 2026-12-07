import { nextFire } from "twilight-scheduled-machine";
import { database } from "./dirsql.js";

export interface ScheduledAgent {
  name: string;
  cron: string;
  // The cron's next fire, as the robot button lists it; undefined for a cron that doesn't parse.
  next?: string;
}

const fire = (find: (cron: string, now: number) => string, cron: string, now: number) => {
  try {
    return find(cron, now) || undefined;
  } catch {
    // A cron that doesn't parse has no fire to show.
  }
};

export const listScheduledAgents = async (root: string, now = Date.now()): Promise<ScheduledAgent[]> => {
  const rows = await database(root).query("SELECT name, cron FROM scheduled ORDER BY name");
  return rows.map(row => {
    const [name, cron] = [String(row.name), String(row.cron)];
    return { name, cron, next: fire(nextFire, cron, now) };
  });
};
