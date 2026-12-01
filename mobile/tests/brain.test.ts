/**
 * L'esprit embarqué : faits du wiki, intentions conversationnelles, aveu honnête.
 * Ces tests tournent sur les vrais assets de l'application (aucune simulation).
 */

import { describe, expect, it } from "vitest";
import { getMind, knowledgeSize } from "../src/brain";
import { BM25Index, tokenize } from "../src/brain/bm25";
import { Mind } from "../src/brain/mind";
import { detectIntent } from "../src/brain/dialogue";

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

  it("embarque le wiki", () => {
    expect(knowledgeSize()).toBeGreaterThan(900);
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

  it("répond au MLG et à la sortie de toile depuis les fiches PvP", () => {
    const mlg = mind.reply("Comment faire un MLG au seau d'eau ?");
    expect(mlg.source).toBe("knowledge");
    expect(mlg.citations[0]).toContain("MLG");

    const web = mind.reply("Comment sortir d'une toile d'araignée ?");
    expect(web.source).toBe("knowledge");
    expect(web.citations[0]).toContain("araignée");
  });

  it("préfère la fiche dont le titre est exactement la question", () => {
    // « Piston collant » sort devant dans BM25, mais la question porte sur le
    // piston : c'est la fiche « Piston » qui doit répondre.
    expect(mind.reply("Combien de blocs un piston pousse-t-il ?").citations[0]).toBe("Piston");
  });

  it("répond à une demande de langue au lieu de sortir une fiche", () => {
    const answer = mind.reply("parle plus français");
    expect(answer.source).toBe("dialogue");
    expect(answer.citations).toEqual([]);
    expect(answer.text).toMatch(/français/i);
    // Le défaut d'origine : la demande tombait sur la fiche « Axolotl ».
    expect(answer.text).not.toMatch(/axolotl/i);
  });

  it("salue sans chercher dans le wiki", () => {
    const answer = mind.reply("Bonjour, ça va ?");
    expect(answer.source).toBe("dialogue");
    expect(answer.text.length).toBeGreaterThan(10);
  });

  it("avoue quand la question ne mène nulle part", () => {
    const answer = mind.reply("Parle-moi de la politique française");
    expect(answer.source).toBe("fallback");
    expect(answer.citations).toEqual([]);
    expect(answer.text).toMatch(/pas compris|pas de fiche|Reformule/i);
  });
});

describe("intentions", () => {
  it("reconnaît les demandes de langue", () => {
    expect(detectIntent("parle plus français")).toBe("language");
    expect(detectIntent("tu peux répondre en français ?")).toBe("language");
    expect(detectIntent("Parle français s'il te plaît")).toBe("language");
  });

  it("reconnaît identité, capacités et politesse", () => {
    expect(detectIntent("qui es-tu ?")).toBe("identity");
    expect(detectIntent("tu comprends ce que je dis ?")).toBe("capability");
    expect(detectIntent("merci beaucoup")).toBe("thanks");
    expect(detectIntent("au revoir")).toBe("farewell");
  });

  it("laisse les questions de jeu au wiki", () => {
    expect(detectIntent("Comment fabriquer une pioche en pierre ?")).toBeNull();
    expect(detectIntent("Où trouver du diamant ?")).toBeNull();
  });
});

describe("choix de la fiche", () => {
  it("ne laisse pas un titre court battre sa variante précise", () => {
    const mind = new Mind(
      new BM25Index([
        { title: "Fer", text: "Le fer se trouve sous terre et sert aux outils." },
        { title: "Fermes automatiques", text: "Une ferme à fer utilise des villageois et des lits." }
      ]),
      11,
      0
    );

    const answer = mind.reply("comment faire une ferme à fer");

    expect(answer.citations[0]).toBe("Fermes automatiques");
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
