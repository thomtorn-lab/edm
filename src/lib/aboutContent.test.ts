import { describe, expect, it } from "vitest";
import { classifyAboutText, isDanishAboutText } from "./aboutContent";

// Real stored descriptions (KultuNaut fixtures, as the adapter stores them).
const VEGA_BOILERPLATE =
  "I Store- Lille VEGA skal garderoben af sikkerhedsmæssige hensyn altid benyttes. Der opkræves garderobeafgift ved indlevering.\n\nSidder du i kørestol eller har du et handicap, som kræver ledsager, skal vi bede dig kontakte VEGA på info@vega.dk eller tlf. + 45 33 25 70 11 på hverdage mellem kl. 13-14.\n\nFind øvrig praktisk info på\n\nwww.vega.dk\n\nEntré";
const AGE_ONLY = "Praktisk info: Aldersgrænse: 18+.\n\nEntré";
const EMPTY_LABELS = "Praktisk info:.\n\nEntré";
const WITCHZ =
  "Den amerikanske artist WITCHZ står klar til at forvandle Pumpehuset til et univers af dybe baslinjer, luftige vokaler og sin dragende, elektroniske lyd søndag d. 13. september 2026";

describe("classifyAboutText (real fixture texts)", () => {
  it("VEGA's cloakroom/accessibility/contact boilerplate (the DJ Aligator listing) is practical-only", () => {
    expect(classifyAboutText(VEGA_BOILERPLATE)).toBe("practical");
  });
  it("a practical text with a unique detail (age limit) is practical, not empty — it is still shown", () => {
    expect(classifyAboutText(AGE_ONLY)).toBe("practical");
  });
  it("bare labels with no values carry no information", () => {
    expect(classifyAboutText(EMPTY_LABELS)).toBe("empty");
    expect(classifyAboutText("Entré")).toBe("empty");
  });
  it("text about the event or artist is 'about', even with practical lines mixed in", () => {
    expect(classifyAboutText(WITCHZ)).toBe("about");
    expect(classifyAboutText(`${WITCHZ}\n\n${VEGA_BOILERPLATE}`)).toBe("about");
  });
  it("no text → null", () => {
    expect(classifyAboutText(null)).toBeNull();
    expect(classifyAboutText("  ")).toBeNull();
  });
});

// Real stored description (e-0cf33ca2): English, with "her" four times and a Danish letter in the artist's name.
const ESCAPISM_OTTA =
  "TECHNO WITHOUT BOUNDARIES.\n\n14th editions deep, Escapism returns to Den Anden Side for what could be our final chapter beneath the iconic Palads.\n\nOn Friday 5 February, we give one of contemporary rave culture’s most unpredictable selectors 3 hours to take us wherever she wants.\n\nFrom her Boiler Room in Manchester and multiple Teletech shows to headlining Distortion Ø 2026, to launching her own global party series HOTTIES, Portuguese DJ and producer ØTTA has carved out a sound entirely her own.\n\nFast-paced techno, Brazilian funk, hypnotic percussion and old-school psytrance. Her debut 2026 album, Pele De Mar, captures it all.\n\nHigh BPM. Higher serotonin.\n\nTwo floors. Nine hours. No phones. No time.\n\nFull lineup TBA.";

describe("isDanishAboutText (QA 2026-11-15)", () => {
  it("Danish About text is hidden, including Danish grammar with no æ/ø/å (Hvaderpaa, Whipped #7)", () => {
    expect(isDanishAboutText(WITCHZ)).toBe(true);
    expect(isDanishAboutText("Syvende udgave af klubnatten Whipped samler Matrixxman, Pamela Svart, zamara og Ctrls bag pulten til en nat med elektronisk dansemusik.")).toBe(true);
  });
  it("practical information is never hidden, in any language", () => {
    expect(isDanishAboutText(VEGA_BOILERPLATE)).toBe(false);
    expect(isDanishAboutText(AGE_ONLY)).toBe(false);
  });
  it("English text is never hidden, also when it names Danish places", () => {
    expect(isDanishAboutText("The legendary Berlin DJ returns to Refshaleøen for a long night of techno with all of their friends.")).toBe(false);
    expect(isDanishAboutText("Shrek Rave returns to Poolen. Where underground rave meets live stage show, the swamp transforms into a full-scale party.")).toBe(false);
    expect(isDanishAboutText("Get ready for the Grand Opening of Cava Søndag x La Boucherie, a night dedicated to the music.")).toBe(false);
  });
  it("regression: the English pronoun \"her\" is not counted as Danish (e-0cf33ca2, ØTTA)", () => {
    expect(isDanishAboutText(ESCAPISM_OTTA)).toBe(false);
  });
  it("Danish text that uses \"her\" (here) is still hidden, with and without æ/ø/å", () => {
    expect(isDanishAboutText("Her på stedet spiller vi techno hele natten, og baren er åben.")).toBe(true);
    expect(isDanishAboutText("Kom og dans med os her hele natten til elektronisk musik.")).toBe(true);
  });
  it("no text, nothing to hide", () => {
    expect(isDanishAboutText(null)).toBe(false);
    expect(isDanishAboutText("")).toBe(false);
  });
});
