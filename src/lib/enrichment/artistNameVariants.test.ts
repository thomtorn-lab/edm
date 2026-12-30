import { describe, expect, it } from "vitest";
import { nameMatchTier } from "./artistNameVariants";

describe("nameMatchTier", () => {
  it.each([
    ["Bicep", "BICEP", "exact"],
    ["Sama’ Abdulhadi", "Sama' Abdulhadi", "glyph"],
    ["Omar–S", "Omar-S", "glyph"],
    ["Omar S", "Omar-S", "variant"],
    ["Nicky Romero", "nickyromero", "variant"],
    ["Aname", "anamē", "variant"],
    ["Ame Live Act", "Âme Live Act", "variant"],
  ])("%s / %s: %s, both ways round", (a, b, tier) => {
    expect(nameMatchTier(a, b)).toBe(tier);
    expect(nameMatchTier(b, a)).toBe(tier);
  });

  it.each([
    ["a missing apostrophe", "Sama' Abdulhadi", "Sama Abdulhadi"],
    ["an added word", "BAIME", "BAIME official"],
    ["a different letter", "Trentemøller", "Trentemoller"],
    ["å is not a", "Pål Strand", "Pal Strand"],
    ["æ is not ae", "Kære Ven", "Kaere Ven"],
    ["other punctuation", "Mr. Oizo", "Mr Oizo"],
    ["four letters or fewer: accents", "Âme", "Ame"],
    ["four letters or fewer: spaces", "K S H", "KSH"],
    ["different names", "Jersey", "Restricted"],
    ["nothing left to compare", "---", "- -"],
  ])("never the same: %s", (_l, a, b) => {
    expect(nameMatchTier(a, b)).toBeNull();
  });
});
