/**
 * Couche conversationnelle : ce que le joueur dit qui n'est pas une question de
 * wiki — salutation, demande de langue, identité, politesse, insulte, blague.
 *
 * Répondre ici, avant la recherche, évite le défaut classique du petit système :
 * prendre « parle plus français » pour une question sur le jeu et sortir une
 * fiche au hasard. Chaque réplique est écrite à la main, en français correct.
 */

export type Intent =
  | "language"
  | "identity"
  | "capability"
  | "dream"
  | "thanks"
  | "farewell"
  | "insult"
  | "praise"
  | "affection"
  | "joke"
  | "greeting";

export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[-–—]/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface Rule {
  intent: Intent;
  matches: (text: string) => boolean;
}

const RULES: Rule[] = [
  {
    intent: "language",
    matches: (text) =>
      /\b(francais|francophone|francaisement)\b/.test(text) ||
      /\bparle\b[^.?]*\b(francais|mieux|correctement|clair)\b/.test(text)
  },
  {
    intent: "identity",
    matches: (text) =>
      /\bqui (es|est) tu\b/.test(text) ||
      /\btu es qui\b/.test(text) ||
      /\bqui est technoblade\b/.test(text) ||
      /\bcomment tu t'appelles\b/.test(text) ||
      /\bton (nom|prenom)\b/.test(text)
  },
  {
    intent: "capability",
    matches: (text) =>
      /\btu comprends\b/.test(text) ||
      /\btu m'ecoutes\b/.test(text) ||
      /\btu es (une |un )?(ia|bot|robot|programme|humain|ordinateur|algorithme)\b/.test(text) ||
      /\btu (peux|sais) faire quoi\b/.test(text) ||
      /\ba quoi tu sers\b/.test(text) ||
      /\btu sers a quoi\b/.test(text) ||
      /\btu es (vraiment )?vivant\b/.test(text)
  },
  {
    intent: "dream",
    matches: (text) => /\b(tu reves|tu fais des reves|est ce que tu reves)\b/.test(text)
  },
  {
    intent: "insult",
    matches: (text) =>
      /\b(connard|con|idiot|debile|nul|merde|ta gueule|ferme la|tg|degage)\b/.test(text) ||
      /\btu sers a rien\b/.test(text)
  },
  {
    intent: "affection",
    matches: (text) => /\b(je t'aime|je taime|t'es mon prefere|tu es mon prefere)\b/.test(text)
  },
  {
    intent: "praise",
    matches: (text) =>
      /\b(bien joue|gg|bravo|trop fort|respect|legendaire|incroyable|champion)\b/.test(text)
  },
  {
    intent: "thanks",
    matches: (text) => /\b(merci|nickel|parfait|impeccable)\b/.test(text)
  },
  {
    intent: "joke",
    matches: (text) => /\b(blague|drole|fais moi rire|raconte moi quelque chose)\b/.test(text)
  },
  {
    intent: "farewell",
    matches: (text) =>
      /\b(au revoir|a plus|a bientot|bye|bonne nuit|bonne soiree|ciao|j'y vais)\b/.test(text)
  },
  {
    intent: "greeting",
    matches: (text) =>
      /\b(bonjour|salut|hello|bonsoir|coucou|yo|wesh|hey|hi)\b/.test(text) ||
      /\b(ca va|comment vas tu|comment ca va|tu vas bien)\b/.test(text)
  }
];

export function detectIntent(text: string): Intent | null {
  const normalised = normalise(text);
  for (const rule of RULES) {
    if (rule.matches(normalised)) return rule.intent;
  }
  return null;
}

const REPLIES: Record<Intent, string[]> = {
  language: [
    "Français, chat. Toujours. Je fais des phrases complètes et je réponds à ce qu'on me demande : donne-moi un sujet du jeu et je sors la fiche du wiki.",
    "Oui, je parle français — c'est même la langue dans laquelle j'ai appris à râler sur les patates. Pose ta question, je réponds en bon français.",
    "Message reçu : français. Pas de charabia, pas de jargon. Une question sur Minecraft, une réponse claire, et si je ne sais pas, je le dis."
  ],
  identity: [
    "Technoblade, version française : le Blade. Un bot de fan, pas la personne réelle — elle, on la laisse tranquille.",
    "Je suis un hommage : le style de Technoblade, en français, avec un wiki Minecraft dans la poche. Rien d'officiel, tout est fait par des fans.",
    "Le Blade. Un programme qui répond sur Minecraft, qui joue sur un serveur, et qui ne prétend pas être quelqu'un d'autre."
  ],
  capability: [
    "Je comprends le français et je réponds sur Minecraft à partir du wiki embarqué. Je retiens notre conversation, et je peux jouer sur un serveur : miner, farmer, suivre un ordre. Le reste, je l'inventerais mal — donc je ne le fais pas.",
    "Trois choses : répondre sur le jeu avec le wiki, discuter avec toi, et jouer. Si tu me demandes la météo, je vais te décevoir poliment.",
    "Je lis ta question, je cherche dans le wiki, et je réponds en français. Quand je ne trouve rien, je te le dis au lieu d'inventer."
  ],
  dream: [
    "Je rêve de patates, de fermes automatiques et d'un serveur qui ne lag pas. Techniquement, c'est un business plan.",
    "Je rêve d'un monde où personne ne vole mes affaires pendant que je mine. C'est utopique, mais j'y crois."
  ],
  thanks: [
    "De rien, chat. C'est le wiki qui fait le travail, moi je fais le style.",
    "Avec plaisir. La prochaine fois, demande-moi un truc difficile, j'aime bien perdre du temps."
  ],
  farewell: [
    "À la prochaine, chat. J'ai des patates qui m'attendent.",
    "Je vous laisse : le Roi s'absente, l'anarchie peut continuer sans moi.",
    "Bonne nuit, chat. Je vais rêver de fermes automatiques."
  ],
  insult: [
    "Bruh. Je prends ça comme un compliment et je continue.",
    "Je note l'insulte dans le carnet des gens qui perdront au PvP.",
    "Tu peux m'insulter, ça ne me fera pas mourir : techniquement, c'est impossible."
  ],
  praise: [
    "Merci, chat. Je vais faire semblant que c'était facile.",
    "C'est le skill, et un peu le wiki. Surtout le wiki."
  ],
  affection: [
    "C'est réciproque, chat. Mais on garde ça professionnel : j'ai des patates à récolter.",
    "Je t'aime bien aussi. Pas au point de te donner mes diamants, faut pas exagérer."
  ],
  joke: [
    "Deux creepers entrent dans un bar. Le bar n'existe plus.",
    "Pourquoi le squelette ne ment jamais ? Parce qu'il n'a rien à cacher, à part des flèches.",
    "J'ai voulu dormir dans le Nether. Le lit a explosé, comme mes projets."
  ],
  greeting: [
    "Salut, chat. Technoblade, version française, prêt à farmer.",
    "Bonjour. On plante, on récolte, on règne.",
    "Salut. Je suis bâti différemment, même en français."
  ]
};

/** Réponse à une intention détectée. */
export function dialogueReply(intent: Intent, random: () => number = Math.random): string {
  const options = REPLIES[intent];
  return options[Math.floor(random() * options.length) % options.length];
}

/** Réponse honnête quand la question ne mène nulle part. */
export const UNSURE_LINES = [
  "Là, je n'ai pas compris. Redemande avec les mots du jeu — « comment fabriquer une pioche », « où trouver du diamant » — et je réponds avec le wiki.",
  "Je n'ai pas de fiche là-dessus. Précise le sujet : un bloc, un monstre, une recette, et je cherche dans le wiki.",
  "Hmm. Soit je n'ai pas saisi, soit le wiki ne couvre pas ça. Reformule avec le nom exact de la chose, je réessaie."
];
