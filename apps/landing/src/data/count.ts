const WORDS = ["none", "one", "two", "three", "four", "five", "six"];

/** A small number as a word, so a sentence can take its count from the data it is about. */
export const count = (n: number): string => WORDS[n] ?? String(n);
