import { fireEvent } from "@testing-library/react";

/** Test helpers for EventExplorer's genre checkboxes ("genre-filter" on desktop, "genre-filter-mobile" in the sheet). */
export type GenreFilterId = "genre-filter" | "genre-filter-mobile";

export function genreBoxes(id: GenreFilterId = "genre-filter"): HTMLInputElement[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>(`#${id}-options input[type="checkbox"]`));
}

export function genreBox(value: string, id: GenreFilterId = "genre-filter"): HTMLInputElement {
  const box = genreBoxes(id).find((b) => b.value === value);
  if (!box) throw new Error(`No genre checkbox "${value}" in #${id}-options`);
  return box;
}

export function checkedGenres(id: GenreFilterId = "genre-filter"): string[] {
  return genreBoxes(id).filter((b) => b.checked).map((b) => b.value);
}

/** Leaves exactly `value` checked ("all" = nothing checked), one click per box. */
export function pickOnlyGenre(value: string, id: GenreFilterId = "genre-filter"): void {
  if (value !== "all" && !genreBox(value, id).checked) fireEvent.click(genreBox(value, id));
  for (const other of checkedGenres(id)) {
    if (other !== value) fireEvent.click(genreBox(other, id));
  }
}
