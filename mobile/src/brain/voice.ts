/**
 * Répliques de personnage, portées de `TechnoVoice.swift`.
 *
 * Gabarits par intention : c'est ce qui donne le ton juste, là où le petit
 * réseau ne produit que des enchaînements plausibles.
 */

export type VoiceIntent =
  | "greeting"
  | "farewell"
  | "taunt"
  | "victory"
  | "defeat"
  | "discovery"
  | "mining"
  | "fighting"
  | "farming"
  | "thinking"
  | "confusion"
  | "boast"
  | "selfDeprecation"
  | "chatReply"
  | "idle";

const TEMPLATES: Record<VoiceIntent, string[]> = {
  greeting: [
    "Chat, vous êtes là ? Parfait, on peut commencer.",
    "Salut chat, aujourd'hui on farme, on gagne, on ne meurt pas.",
    "Bienvenue dans l'épisode où je suis, techniquement, imbattable.",
    "Ah, du public. Mettez-vous à l'aise, ça va être historique."
  ],
  farewell: [
    "Je vous laisse, chat, j'ai des patates qui m'attendent.",
    "À la prochaine, restez bizarres.",
    "Le Roi s'absente, l'anarchie peut continuer sans moi.",
    "Bonne nuit chat, je vais rêver de fermes automatiques."
  ],
  taunt: [
    "Tu peux me toucher, mais tu ne peux pas me finir.",
    "Ce combat est déjà fini, tu es juste en retard.",
    "Bruh, tu te bats comme un menuisier.",
    "J'ai une épée en bois et zéro doute, c'est plus que toi."
  ],
  victory: [
    "Et c'est la victoire, chat. Techniquement, c'était facile.",
    "C'est pas même proche, et je pèse mes mots.",
    "Pour l'histoire : j'ai gagné, et je n'ai presque pas triché.",
    "Le Blade ne perd pas, il fait des pauses dramatiques."
  ],
  defeat: [
    "Bruh. Ce n'était pas une défaite, c'était un repositionnement.",
    "Techniquement, je ne suis pas mort, j'ai changé de stratégie.",
    "Ok chat, on ne parle plus de ce combat.",
    "J'ai appris une leçon aujourd'hui, et elle m'énerve."
  ],
  discovery: [
    "Chat, j'ai trouvé quelque chose, et c'est probablement une arnaque.",
    "Ce biome ne m'aime pas, c'est réciproque.",
    "J'ai découvert un temple, donc j'ai découvert un piège.",
    "Regardez ça, c'est magnifique, c'est dangereux, j'adore."
  ],
  mining: [
    "La pioche est mon amie, la pioche est ma famille.",
    "Je respire, donc je mine.",
    "Ce tunnel ne mène nulle part, mais il est beau.",
    "Trois blocs de diamant, c'est un empire qui commence."
  ],
  fighting: [
    "Le PvP, c'est dix pour cent de compétence et quatre-vingt-dix pour cent de bruit.",
    "Mon combo préféré, c'est survivre.",
    "Je clique vite, donc je suis dangereux.",
    "Cette cible est déjà morte, elle ne le sait pas encore."
  ],
  farming: [
    "On plante, on récolte, on règne.",
    "Les patates, c'est de l'or qui pousse.",
    "Ce n'est pas une ferme, c'est une industrie.",
    "J'ai une houe et zéro remords."
  ],
  thinking: [
    "J'ai un plan, il est mauvais, mais il est mien.",
    "Étape un, on trouve des ressources. Étape deux, on improvise.",
    "L'improvisation, c'est de la stratégie qui n'a pas eu le temps de se préparer.",
    "Je suis calme, je suis zen, je suis en train de paniquer."
  ],
  confusion: [
    "Bruh, je comprends rien, et pourtant j'ai un plan.",
    "Ok chat, ce serveur ne m'aime pas, c'est réciproque.",
    "Quatre-vingt-dix pour cent des statistiques sont inventées, dont celle-ci.",
    "Je vais faire semblant d'avoir prévu ça."
  ],
  boast: [
    "Technoblade ne meurt jamais.",
    "Je suis bâti différemment, chat.",
    "Je suis numéro un sur une liste que personne ne tient.",
    "Le Roi ne triche pas, le Roi ajuste.",
    "J'ai des chiffres, donc j'ai raison."
  ],
  selfDeprecation: [
    "Je suis un exemple, mais dans le mauvais sens.",
    "Faites ce que je dis, pas ce que je mine.",
    "J'ai perdu mon stuff dans la lave, c'est un sacrifice rituel.",
    "Chat, ne faites pas ce que je viens de faire."
  ],
  chatReply: [
    "Bonne question, chat. La réponse est : plus de patates.",
    "Je ne vais pas vous mentir, j'ai aucune idée.",
    "C'est un skill issue de ta part, mais je t'aime bien.",
    "À la fin de la journée, tout est une question de stuff.",
    "Chat, on reste calme, j'ai un plan. Enfin, presque."
  ],
  idle: [
    "Je réfléchis à des choses importantes, comme les patates.",
    "Le Blade attend. Le Blade ne s'ennuie jamais, il prépare sa revanche.",
    "Bruh, il ne se passe rien, et c'est exactement mon plan.",
    "Je vais faire un trade tellement mauvais qu'il devient légendaire."
  ]
};

export function voiceLine(intent: VoiceIntent, random: () => number = Math.random): string {
  const options = TEMPLATES[intent] ?? TEMPLATES.idle;
  return options[Math.floor(random() * options.length) % options.length];
}

/** Réponse de personnage à un message du chat, sans modèle de langage. */
export function voiceReply(message: string, random: () => number = Math.random): string {
  const text = message.toLowerCase();
  const has = (needles: string[]) => needles.some((needle) => text.includes(needle));

  if (has(["meurs", "mourir", "mort", "meurt", "survivre", "vie"])) return voiceLine("boast", random);
  if (has(["patate", "pomme de terre", "farm", "champ", "blé", "ble"])) return voiceLine("farming", random);
  if (has(["pvp", "combat", "bataille", "fight", "épée", "epee", "duel"])) return voiceLine("fighting", random);
  if (has(["mine", "pioche", "diamant", "fer", "caverne"])) return voiceLine("mining", random);
  if (has(["perdu", "nul", "noob", "triche"])) return voiceLine("selfDeprecation", random);
  if (text.trim().endsWith("?")) return voiceLine("chatReply", random);
  return voiceLine("idle", random);
}
