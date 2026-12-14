/* supplemental-words.js — hand-curated crossword vocabulary for the
 * categories WordNet 3.0 either lacks or mis-clues:
 *
 *   • country names      • capitals of countries   • holidays
 *   • historical figures • celebrities / famous people
 *
 * Why this file exists:
 *   WordNet's proper-noun glosses frequently self-reference ("...split into
 *   East Germany and West Germany...", "the capital of Tunisia" for TUNIS,
 *   "the Turing machine", "male musk deer"), which trips the leak check and
 *   drops the word entirely. WordNet also has no entries for many modern
 *   celebrities (Cher, Bieber, Oprah...) and some holidays (Diwali, Holi...).
 *   Meanwhile WordNet sometimes picks the wrong sense for a famous person
 *   (EINSTEIN -> "someone of exceptional intellectual ability", MADONNA ->
 *   "the mother of Jesus").
 *
 * Every definition below is written to be:
 *   - leak-free: it never contains the answer word, any regular derivative of
 *     it, or any irregular inflection (the build re-checks with isUsableGloss
 *     and reports anything that slips through);
 *   - fair: a solver with the crossings can recognize the answer;
 *   - accurate and recognizable.
 *
 * Fields:
 *   w         answer word (lowercase, 3-15 letters, single word only)
 *   d         the clue / definition
 *   cat       category, for build reporting
 *   override  true = replace WordNet's gloss even when the word already exists
 *             (used only where WordNet picks the wrong sense of a famous
 *             person). Absent/false = only fill a gap when the word is
 *             missing, so we never downgrade a good WordNet gloss.
 *
 * To add more: append entries below. The build gap-fills missing words and
 * skips (non-override) entries whose word already has a good gloss.
 */

const SUPPLEMENTAL_WORDS = [
  /* ------------------------------ countries ------------------------------ */
  // Dropped by the leak check (self-referential glosses) or absent from
  // WordNet as single words. Definitions avoid the country's own name.
  { w: "america",    d: "a country in the Western Hemisphere; the United States", cat: "country" },
  { w: "canada",     d: "a country in northern North America; the second-largest in the world by area", cat: "country" },
  { w: "germany",    d: "a republic in central Europe; reunified in 1990 after the Cold War", cat: "country" },
  { w: "austria",    d: "a mountainous republic in central Europe; formerly ruled by the Habsburgs", cat: "country" },
  { w: "poland",     d: "a republic in central Europe; invaded by Germany in 1939, starting World War II", cat: "country" },
  { w: "iran",       d: "a theocratic Islamic republic in southwestern Asia; formerly known as Persia", cat: "country" },
  { w: "iraq",       d: "a republic in the Middle East; home of the ancient civilization of Mesopotamia", cat: "country" },
  { w: "ethiopia",   d: "a republic in northeastern Africa; formerly known as Abyssinia", cat: "country" },
  { w: "kenya",      d: "a republic in eastern Africa; independent from the United Kingdom in 1963", cat: "country" },
  { w: "fiji",       d: "an island nation in the South Pacific; a member of the British Commonwealth", cat: "country" },
  { w: "mali",       d: "a landlocked country in western Africa; once part of a great medieval empire", cat: "country" },
  { w: "bosnia",     d: "a country in southeastern Europe on the Adriatic Sea", cat: "country" },
  { w: "britain",    d: "an island country in northwestern Europe; also called the United Kingdom", cat: "country" },
  { w: "ireland",    d: "an island country in northwestern Europe; divided in 1921", cat: "country" },
  { w: "armenia",    d: "a country in the South Caucasus between the Black and Caspian Seas", cat: "country" },
  { w: "mozambique", d: "a country in southeastern Africa on the Indian Ocean", cat: "country" },
  { w: "namibia",    d: "a country in southern Africa; formerly known as South West Africa", cat: "country" },
  { w: "comoros",    d: "an island nation in the Indian Ocean off the east coast of Africa", cat: "country" },
  { w: "montenegro", d: "a country in southeastern Europe; its capital is Podgorica", cat: "country" },
  { w: "vatican",    d: "the smallest independent state in the world; the papal enclave within Rome", cat: "country" },

  /* ------------------------------- capitals ------------------------------ */
  { w: "riga",       d: "the capital and largest city of Latvia", cat: "capital" },
  { w: "damascus",   d: "an ancient city and the capital of Syria", cat: "capital" },
  { w: "tunis",      d: "a capital and major port city in northern Africa", cat: "capital" },
  { w: "thimphu",    d: "the capital of Bhutan", cat: "capital" },
  { w: "naypyidaw",  d: "the capital and largest city of Myanmar", cat: "capital" },
  { w: "moroni",     d: "the capital and largest city of Comoros", cat: "capital" },
  { w: "bissau",     d: "the capital of a former Portuguese colony in West Africa", cat: "capital" },
  { w: "yamoussoukro", d: "the official capital of Ivory Coast", cat: "capital" },

  /* ------------------------------- holidays ------------------------------ */
  // Absent from WordNet. Single-word names only.
  { w: "diwali",     d: "a major Hindu festival of lights celebrating the victory of light over darkness", cat: "holiday" },
  { w: "holi",       d: "the Hindu spring festival of colors, celebrated with colored powders and water", cat: "holiday" },
  { w: "eid",        d: "an Islamic festival marking the end of Ramadan or of the pilgrimage to Mecca", cat: "holiday" },
  { w: "pongal",     d: "a Tamil harvest festival celebrated in mid-January", cat: "holiday" },
  { w: "onam",       d: "a harvest festival celebrated in the southern Indian state of Kerala", cat: "holiday" },
  { w: "losar",      d: "the Tibetan New Year, celebrated in February or March", cat: "holiday" },
  { w: "songkran",   d: "the Thai New Year festival, marked by water-splashing in April", cat: "holiday" },
  { w: "obon",       d: "a Japanese festival honoring the spirits of one's ancestors", cat: "holiday" },
  { w: "vesak",      d: "the Buddhist holiday celebrating the birth, enlightenment, and passing of Buddha", cat: "holiday" },
  { w: "milad",      d: "a Muslim holiday celebrating the birthday of the Prophet Muhammad", cat: "holiday" },
  { w: "ashura",     d: "a day of fasting and mourning observed by Shia Muslims", cat: "holiday" },

  /* --------------------------- historical figures ------------------------ */
  // pasteur/turing were leak-dropped; genghis absent. einstein overridden
  // because WordNet clues it with the generic "genius" sense.
  { w: "pasteur",    d: "a French chemist and biologist who developed methods to kill microbes in food and drink", cat: "historical" },
  { w: "turing",     d: "a British mathematician and logician; a pioneer of computing and codebreaking", cat: "historical" },
  { w: "genghis",    d: "the Mongol ruler who founded the largest contiguous empire in history", cat: "historical" },
  { w: "einstein",   d: "a German-American theoretical physicist who developed the theory of relativity; Nobel laureate", cat: "historical", override: true },

  /* ------------------------------ celebrities ---------------------------- */
  // Modern famous people WordNet lacks. madonna overridden (WordNet has the
  // religious sense); the rest are gap-filled.
  { w: "cher",       d: "an American singer and actress; a major solo pop-rock star", cat: "celebrity" },
  { w: "bieber",     d: "a Canadian pop singer who became a teen idol", cat: "celebrity" },
  { w: "adele",      d: "a British singer known for her powerful soulful ballads", cat: "celebrity" },
  { w: "beyonce",    d: "an American singer and songwriter; a hugely influential pop icon", cat: "celebrity" },
  { w: "rihanna",    d: "a Barbadian singer and businesswoman; a major pop star", cat: "celebrity" },
  { w: "eminem",     d: "an American rapper and producer; one of the best-selling musicians of all time", cat: "celebrity" },
  { w: "oprah",      d: "an American talk-show host and media mogul", cat: "celebrity" },
  { w: "brando",     d: "an American actor known for intense and powerful dramatic roles", cat: "celebrity" },
  { w: "depp",       d: "an American actor known for eccentric and unconventional roles", cat: "celebrity" },
  { w: "jolie",      d: "an American actress and filmmaker; a UN humanitarian", cat: "celebrity" },
  { w: "serena",     d: "an American tennis champion with many Grand Slam titles", cat: "celebrity" },
  { w: "jlo",        d: "an American singer and actress; also known as Jennifer Lopez", cat: "celebrity" },
  { w: "bezos",      d: "an American business magnate who founded Amazon", cat: "celebrity" },
  { w: "musk",       d: "a South African-born American business magnate; CEO of Tesla and SpaceX", cat: "celebrity" },
  { w: "madonna",    d: "an American singer and actress; often called the queen of pop", cat: "celebrity", override: true },
];

module.exports = { SUPPLEMENTAL_WORDS };