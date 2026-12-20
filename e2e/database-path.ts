import { join } from "node:path";

export const databasePath = (home: string) => join(home, "data", "mantra", "mantra.db");
