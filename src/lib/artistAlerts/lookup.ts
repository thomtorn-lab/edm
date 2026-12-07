/** The answer of /api/artist-alerts/lookup: the one followable artist whose identity key is the search text. */
export interface ArtistLookupMatch {
  id: string;
  displayName: string;
  upcomingEvents: number;
}
