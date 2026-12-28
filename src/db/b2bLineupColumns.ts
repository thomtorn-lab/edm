import { sql } from "drizzle-orm";
import { events } from "./schema";
import { CULTURE_BOX_SOURCE_ID } from "@/lib/b2bLineup";

/** What lineupEntriesFor (src/lib/b2bLineup.ts) needs beside title and artists. Only Culture Box writes B2B pairs in the description, so no other text is fetched. */
export const b2bLineupColumns = {
  canonicalSourceId: events.canonicalSourceId,
  description: sql<string | null>`case when ${events.canonicalSourceId} = ${CULTURE_BOX_SOURCE_ID} then ${events.description} end`,
};
