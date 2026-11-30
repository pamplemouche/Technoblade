/** Vocabulaire caractère → indice, identique à celui de l'entraînement. */

export class Vocabulary {
  readonly symbols: string[];
  readonly unknown: number;
  private readonly lookup = new Map<string, number>();

  constructor(symbols: string[]) {
    const unique = [...new Set(symbols)].sort();
    this.symbols = unique.length > 0 ? unique : [" "];
    this.symbols.forEach((symbol, index) => this.lookup.set(symbol, index));
    this.unknown = this.lookup.get(" ") ?? 0;
  }

  static fromArchive(symbols: string): Vocabulary {
    return new Vocabulary([...symbols]);
  }

  get size(): number {
    return this.symbols.length;
  }

  indexOf(character: string): number {
    return this.lookup.get(character) ?? this.unknown;
  }

  characterAt(index: number): string {
    return this.symbols[index] ?? " ";
  }

  encode(text: string): number[] {
    return [...text].map((character) => this.indexOf(character));
  }

  decode(indices: number[]): string {
    return indices.map((index) => this.characterAt(index)).join("");
  }
}
