/** LC class letters with short names for browse (UX-14). */

export const LC_CLASSES: { letter: string; name: string }[] = [
  { letter: "A", name: "General works" },
  { letter: "B", name: "Philosophy, Psychology, Religion" },
  { letter: "C", name: "Auxiliary sciences of history" },
  { letter: "D", name: "World history" },
  { letter: "E", name: "History of the Americas" },
  { letter: "F", name: "History of the Americas" },
  { letter: "G", name: "Geography, Anthropology, Recreation" },
  { letter: "H", name: "Social sciences" },
  { letter: "J", name: "Political science" },
  { letter: "K", name: "Law" },
  { letter: "L", name: "Education" },
  { letter: "M", name: "Music" },
  { letter: "N", name: "Fine arts" },
  { letter: "P", name: "Language and literature" },
  { letter: "Q", name: "Science" },
  { letter: "R", name: "Medicine" },
  { letter: "S", name: "Agriculture" },
  { letter: "T", name: "Technology" },
  { letter: "U", name: "Military science" },
  { letter: "V", name: "Naval science" },
  { letter: "Z", name: "Bibliography, Library science" },
];

/** Theology-heavy subclasses under B for browse entry. */
export const B_SUBCLASSES: { letter: string; name: string }[] = [
  { letter: "BL", name: "Religions, Mythology" },
  { letter: "BR", name: "Christianity" },
  { letter: "BS", name: "The Bible" },
  { letter: "BT", name: "Doctrinal theology" },
  { letter: "BV", name: "Practical theology" },
  { letter: "BX", name: "Christian denominations" },
];
