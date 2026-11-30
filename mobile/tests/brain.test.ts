/**
 * Parité avec l'esprit Swift : mêmes questions, mêmes fiches, mêmes refus.
 * Ces tests tournent sur les vrais assets embarqués (aucune simulation).
 */

import { describe, expect, it } from "vitest";
import { getMind, knowledgeSize } from "../src/brain";
import { BM25Index, tokenize } from "../src/brain/bm25";
import { tidy } from "../src/brain/mind";

const QUESTIONS = [
  "Comment on fabrique une pioche en pierre ?",
  "À quelle couche trouve-t-on le diamant ?",
  "Comment rejoindre un Realm ?",
  "Combien de blocs un piston pousse-t-il ?",
  "Comment se reproduisent les vaches ?",
  "Quelle est la recette du coffre de l'End ?",
  "Comment vaincre le dragon de l'End ?"
];

describe("esprit embarqué", () => {
  const mind = getMind();

  it("embarque le wiki et les poids du réseau", () => {
    expect(knowledgeSize()).toBeGreaterThan(900);
    expect(mind.parameterCount).toBe(29418);
    expect(mind.vocabulary.size).toBe(90);
  });

  it("répond aux sept questions de référence depuis le wiki", () => {
    const answers = QUESTIONS.map((question) => mind.reply(question));
    const grounded = answers.filter((answer) => answer.source === "knowledge");
    expect(grounded.length).toBe(7);
    for (const answer of answers) {
      expect(answer.citations.length).toBeGreaterThan(0);
      expect(answer.text).toMatch(/^D'après le wiki « .+ » : .+\./);
    }
  });

  it("cite la bonne fiche pour le diamant et le piston", () => {
    expect(mind.reply("À quelle couche trouve-t-on le diamant ?").citations[0]).toBe("Diamant");
    const piston = mind.reply("Combien de blocs un piston pousse-t-il ?");
    expect(piston.text).toContain("douze");
  });

  it("salue sans chercher dans le wiki", () => {
    const answer = mind.reply("Bonjour, ça va ?");
    expect(answer.source).toBe("model");
    expect(answer.text.length).toBeGreaterThan(10);
  });

  it("préfère la fiche dont le titre est exactement la question", () => {
    // « Piston collant » sort devant dans BM25, mais la question porte sur le
    // piston : c'est la fiche « Piston » qui doit répondre.
    const answer = mind.reply("Combien de blocs un piston pousse-t-il ?");
    expect(answer.citations[0]).toBe("Piston");
  });

  it("laisse parler le réseau hors du wiki", () => {
    const answer = mind.reply("Parle-moi de la politique française");
    expect(answer.source).toBe("model");
    expect(answer.text.length).toBeGreaterThan(10);
    expect(answer.citations).toEqual([]);
  });

  it("génère des phrases stables et lisibles", () => {
    const line = mind.generate("Comment farmer", 60);
    expect(line.length).toBeGreaterThan(5);
    expect(tidy("aaabc")).toBe("aabc");
    expect(tidy("bonjour")).toBe("bonjour");
  });
});

describe("récupération BM25", () => {
  it("préfère la ferme au minerai de fer", () => {
    const index = new BM25Index([
      { title: "Fer", text: "Le fer se trouve sous terre et sert aux outils." },
      { title: "Fermes automatiques", text: "Une ferme à fer utilise des villageois et des lits." }
    ]);
    expect(index.search("comment faire une ferme à fer")[0].chunk.title).toBe("Fermes automatiques");
  });

  it("récompense l'expression exacte", () => {
    const index = new BM25Index([
      { title: "Villageois", text: "Un villageois échange des émeraudes." },
      { title: "Commerce", text: "Le commerce à l'ancienne se fait avec un villageois bloqué." }
    ]);
    expect(index.search("commerce à l'ancienne")[0].chunk.title).toBe("Commerce");
  });

  it("racinise les pluriels et ignore les mots vides", () => {
    expect(tokenize("Les pistons poussent des blocs")).toEqual(["piston", "poussent", "bloc"]);
    expect(tokenize("de la et")).toEqual([]);
  });
});
