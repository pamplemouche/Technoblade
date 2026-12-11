/**
 * Connexion au compte Microsoft depuis l'application, portée de `Auth.swift`.
 *
 * Flux « appareil » : l'app affiche un code, le joueur le saisit sur
 * microsoft.com/link, puis on échange le jeton Microsoft contre un jeton
 * Xbox Live et enfin XSTS — celui que parle l'API des Realms **Bedrock**
 * (`pocket.realms.minecraft.net`).
 *
 * Aucun secret n'est embarqué : `00000000402b5328` est le client public des
 * lanceurs Minecraft. Les jetons restent sur l'appareil (expo-secure-store).
 *
 * Ce client appartient à **Live Connect**, pas à Entra ID : la demande de code
 * doit partir de `login.live.com/oauth20_connect.srf`. Sur le point d'entrée
 * `login.microsoftonline.com/consumers`, Entra ID ne connaît pas cet
 * identifiant et répond « AADSTS700016 : application introuvable ».
 */

export interface AuthEndpoints {
  deviceCode: string;
  token: string;
  xboxUserAuth: string;
  xsts: string;
  realmsBase: string;
  playfabLogin: string;
  playfabRelyingParty: string;
  servicesSession: string;
  multiplayerSession: string;
  /** Profil Xbox : repli quand XSTS omet `gtg`/`xid`. */
  profileSettings?: string;
  /** Services Minecraft Java : login_with_xbox, profil, entitlements. */
  minecraftServicesBase?: string;
  /** Session server Java : `join` pour les serveurs online-mode. */
  sessionServerBase?: string;
}

export const MINECRAFT_CLIENT_ID = '00000000402b5328';

export const DEFAULT_ENDPOINTS: AuthEndpoints = {
  deviceCode: 'https://login.live.com/oauth20_connect.srf',
  token: 'https://login.live.com/oauth20_token.srf',
  xboxUserAuth: 'https://user.auth.xboxlive.com/user/authenticate',
  xsts: 'https://xsts.auth.xboxlive.com/xsts/authorize',
  realmsBase: 'https://pocket.realms.minecraft.net',
  playfabLogin: 'https://20ca2.playfabapi.com/Client/LoginWithXbox',
  playfabRelyingParty: 'https://b980a380.minecraft.playfabapi.com/',
  servicesSession: 'https://authorization.franchise.minecraft-services.net/api/v1.0/session/start',
  multiplayerSession: 'https://authorization.franchise.minecraft-services.net/api/v1.0/multiplayer/session/start',
  profileSettings: 'https://profile.xboxlive.com/users/me/profile/settings',
  minecraftServicesBase: 'https://api.minecraftservices.com',
  sessionServerBase: 'https://sessionserver.mojang.com',
};

/** Audience XSTS qui porte les claims `xid` (XUID) et `gtg` (Gamertag). */
export const MULTIPLAYER_RELYING_PARTY = 'https://multiplayer.minecraft.net/';
/** Audience XSTS acceptée par `profile.xboxlive.com` pour le repli. */
export const XBOX_PROFILE_RELYING_PARTY = 'http://xboxlive.com';
/** Audience XSTS des services Minecraft Java (`login_with_xbox`). */
export const JAVA_RELYING_PARTY = 'rp://api.minecraftservices.com/';

/** Profil Java Edition officiel, celui qu'un serveur online-mode vérifie. */
export interface JavaProfile {
  /** UUID sans tirets, tel que renvoyé par les services Minecraft. */
  id: string;
  name: string;
  /** Jeton d'accès Minecraft : sert au `join` du session server. */
  accessToken: string;
  /** Expiration du jeton (ms epoch), d'après `expires_in`. */
  expiresAt: number;
}

/** Domaine annoncé dans l'assertion NetherNet du client. */
export const NETHERNET_IDP_DOMAIN = 'https://authorization.franchise.minecraft-services.net';

/** Portée Xbox Live des Realms Bedrock, identique à celle du serveur Swift. */
export const BEDROCK_SCOPE = 'service::user.auth.xboxlive.com::MBI_SSL';

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
  message: string;
}

export interface Account {
  gamertag: string;
  xuid: string;
  userHash: string;
  xstsToken: string;
  /** Jeton Xbox Live brut : nécessaire pour une seconde audience (Minecraft). */
  xblToken?: string;
  refreshToken?: string;
  /** Date (ms) d'obtention du jeton XSTS ; il expire en ~12 h. */
  obtainedAt: number;
}

export type LoginState =
  | { status: 'pending' }
  | { status: 'connected'; account: Account }
  | { status: 'failed'; message: string };

export class AuthError extends Error {
  code: string;
  /** Statut HTTP quand l'erreur vient d'une réponse serveur. */
  status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface XBLToken {
  token: string;
  userHash: string;
  gamertag: string;
  xuid: string;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class MicrosoftAuth {
  private readonly endpoints: AuthEndpoints;
  private readonly clientId: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: { endpoints?: Partial<AuthEndpoints>; clientId?: string; fetchImpl?: FetchLike } = {}) {
    this.endpoints = { ...DEFAULT_ENDPOINTS, ...options.endpoints };
    this.clientId = options.clientId ?? MINECRAFT_CLIENT_ID;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  get realmsBaseUrl(): string {
    return this.endpoints.realmsBase;
  }

  // MARK: - Étape 1 : code d'appareil

  async startDeviceCode(): Promise<DeviceCode> {
    const response = await this.fetchImpl(this.endpoints.deviceCode, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ client_id: this.clientId, scope: BEDROCK_SCOPE, response_type: 'device_code' }),
    });
    const text = await response.text();
    if (!response.ok) throw new AuthError('server', microsoftError(response.status, text));

    const body = parseJson(text);
    if (!body?.device_code || !body?.user_code || !body?.verification_uri) {
      throw new AuthError('malformed', 'réponse de code d’appareil incomplète');
    }
    return {
      deviceCode: String(body.device_code),
      userCode: String(body.user_code),
      verificationUri: String(body.verification_uri),
      expiresIn: Number(body.expires_in ?? 900),
      interval: Number(body.interval ?? 5),
      message: String(body.message ?? `Saisissez le code sur ${body.verification_uri}`),
    };
  }

  // MARK: - Étape 2 : sondage du jeton

  /**
   * Un sondage. `pending` tant que le joueur n'a pas validé le code ; le joueur
   * peut aussi refuser, ou laisser le code expirer.
   */
  async poll(deviceCode: string): Promise<LoginState> {
    const response = await this.fetchImpl(this.endpoints.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        client_id: this.clientId,
        device_code: deviceCode,
      }),
    });
    const text = await response.text();

    if (response.ok) {
      const body = parseJson(text);
      if (!body?.access_token) throw new AuthError('malformed', 'access_token absent');
      const account = await this.authenticate(
        String(body.access_token),
        body.refresh_token ? String(body.refresh_token) : undefined,
      );
      return { status: 'connected', account };
    }

    const body = parseJson(text);
    switch (body?.error) {
      case 'authorization_pending':
      case 'slow_down':
        return { status: 'pending' };
      case 'expired_token':
        return { status: 'failed', message: 'Code expiré, recommencez la connexion.' };
      case 'authorization_declined':
        return { status: 'failed', message: 'Connexion refusée depuis le site Microsoft.' };
      default:
        return { status: 'failed', message: microsoftError(response.status, text) };
    }
  }

  /** Renouvelle le jeton Microsoft sans redemander de code. */
  async refresh(refreshToken: string): Promise<Account> {
    const response = await this.fetchImpl(this.endpoints.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({
        grant_type: 'refresh_token',
        client_id: this.clientId,
        refresh_token: refreshToken,
        scope: BEDROCK_SCOPE,
      }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new AuthError('refresh', `jeton Microsoft expiré (${response.status}) : reconnectez le compte`);
    }
    const body = parseJson(text);
    if (!body?.access_token) throw new AuthError('malformed', 'access_token absent au renouvellement');
    return this.authenticate(
      String(body.access_token),
      body.refresh_token ? String(body.refresh_token) : refreshToken,
    );
  }

  // MARK: - Étape 3 : Xbox Live puis XSTS

  async authenticate(msAccessToken: string, refreshToken?: string): Promise<Account> {
    const xbl = await this.xboxLiveToken(msAccessToken);
    // L'audience Realms fournit le jeton utilisé par l'API des Realms ;
    // l'audience multiplayer porte les claims d'identité. Les deux sont
    // demandées en parallèle pour ne pas allonger la connexion.
    const [multiplayer, realms] = await Promise.all([
      this.xstsToken(xbl.token, xbl.userHash, MULTIPLAYER_RELYING_PARTY),
      this.xstsToken(xbl.token, xbl.userHash),
    ]);
    const identity = await this.identityClaims(xbl, multiplayer, realms);
    return {
      gamertag: identity.gamertag,
      xuid: identity.xuid,
      userHash: realms.userHash || multiplayer.userHash || xbl.userHash,
      xstsToken: realms.token,
      xblToken: xbl.token,
      refreshToken,
      obtainedAt: Date.now(),
    };
  }

  /** Complète XUID/Gamertag si XSTS ne les a pas inclus dans ses claims. */
  private async identityClaims(
    xbl: XBLToken,
    multiplayer: XBLToken,
    realms: XBLToken,
  ): Promise<{ gamertag: string; xuid: string }> {
    let gamertag = multiplayer.gamertag || realms.gamertag || xbl.gamertag;
    let xuid = multiplayer.xuid || realms.xuid || xbl.xuid;
    if (gamertag && xuid) return { gamertag, xuid };

    try {
      const profile = await this.xboxProfile(xbl, multiplayer);
      gamertag = gamertag || profile.gamertag;
      xuid = xuid || profile.xuid;
    } catch (error) {
      // Un profil indisponible ne doit pas bloquer une session qui a déjà un
      // XUID ; il ne devient fatal que si aucune identité n'a été trouvée.
      if (!gamertag && !xuid) throw error;
    }
    return { gamertag, xuid };
  }

  /**
   * `profile.xboxlive.com` peut renvoyer 401 avec le jeton multiplayer :
   * on redemande alors un XSTS pour son audience, puis on réessaie.
   */
  private async xboxProfile(xbl: XBLToken, xsts: XBLToken): Promise<{ gamertag: string; xuid: string }> {
    try {
      return await this.fetchXboxProfile(xsts);
    } catch (error) {
      if (!(error instanceof AuthError) || error.status !== 401) throw error;
      const profileXsts = await this.xstsToken(xbl.token, xbl.userHash, XBOX_PROFILE_RELYING_PARTY);
      return this.fetchXboxProfile(profileXsts);
    }
  }

  private async fetchXboxProfile(xsts: XBLToken): Promise<{ gamertag: string; xuid: string }> {
    const base = this.endpoints.profileSettings ?? DEFAULT_ENDPOINTS.profileSettings!;
    const separator = base.includes('?') ? '&' : '?';
    const response = await this.fetchImpl(`${base}${separator}settings=Gamertag`, {
      headers: {
        accept: 'application/json',
        authorization: `XBL3.0 x=${xsts.userHash};${xsts.token}`,
        'x-xbl-contract-version': '2',
      },
    });
    const text = await response.text();
    if (!response.ok) {
      throw new AuthError('server', `Profil Xbox ${response.status} : ${text.slice(0, 160)}`, response.status);
    }
    const body = parseJson(text);
    const user = Array.isArray(body?.profileUsers) ? body.profileUsers[0] : null;
    const settings = Array.isArray(user?.settings) ? user.settings : [];
    const gamertag = settings.find((setting: any) => setting?.id === 'Gamertag')?.value;
    return {
      gamertag: gamertag ? String(gamertag) : '',
      xuid: user?.id ? String(user.id) : '',
    };
  }

  /**
   * Jeton multiplayer NetherNet, lié à la clé publique P-384 du client.
   *
   * Chaîne : XSTS PlayFab → session PlayFab → jeton des services Minecraft →
   * `/multiplayer/session/start`. Ce jeton est le `token` de l'assertion SDP
   * `a=identity` ; sans lui, un serveur 26.60+ refuse l'offre.
   */
  async multiplayerToken(
    account: Account,
    publicKey: string,
    options: { version?: string; treatments?: string[] } = {},
  ): Promise<string> {
    return this.signedMultiplayerToken(await this.bedrockServicesToken(account, options), publicKey);
  }

  /** Signe le jeton multiplayer avec un jeton de services déjà obtenu. */
  async signedMultiplayerToken(mcToken: string, publicKey: string): Promise<string> {
    const response = await this.fetchImpl(this.endpoints.multiplayerSession, {
      method: 'POST',
      headers: {
        accept: '*/*',
        authorization: mcToken,
        'content-type': 'application/json',
        'user-agent': 'libhttpclient/1.0.0.0',
      },
      body: JSON.stringify({ publicKey }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new AuthError('server', `Jeton multiplayer refusé (${response.status}) : ${text.slice(0, 160)}`);
    }
    const body = parseJson(text);
    const token = body?.result?.signedToken ?? body?.signedToken;
    if (!token) throw new AuthError('malformed', 'Jeton multiplayer absent de la réponse.');
    return String(token);
  }

  /** Jeton des services Bedrock, utilisé par le signaling NetherNet des Realms. */
  async bedrockServicesToken(
    account: Account,
    options: { version?: string; treatments?: string[] } = {},
  ): Promise<string> {
    const ticket = await this.playfabTicket(account);
    const session = await this.postJson(this.endpoints.servicesSession, {
      device: {
        applicationType: 'MinecraftPE',
        gameVersion: options.version ?? '1.26.70',
        id: randomUuid(),
        memory: String(8 * 1024 * 1024 * 1024),
        platform: 'Windows10',
        playFabTitleId: '20CA2',
        storePlatform: 'uwp.store',
        ...(options.treatments?.length ? { treatmentOverrides: options.treatments } : {}),
        type: 'Windows10',
      },
      user: { token: ticket, tokenType: 'PlayFab' },
    });
    const mcToken = session?.result?.authorizationHeader;
    if (!mcToken) throw new AuthError('server', 'Les services Minecraft n’ont pas renvoyé de jeton de session.');
    return String(mcToken);
  }

  private async playfabTicket(account: Account): Promise<string> {
    const xsts = await this.xstsFor(this.endpoints.playfabRelyingParty, account);
    const playfab = await this.postJson(this.endpoints.playfabLogin, {
      CreateAccount: true,
      EncryptedRequest: null,
      InfoRequestParameters: {
        GetCharacterInventories: false,
        GetCharacterList: false,
        GetPlayerProfile: true,
        GetPlayerStatistics: false,
        GetTitleData: false,
        GetUserAccountInfo: true,
        GetUserData: false,
        GetUserInventory: false,
        GetUserReadOnlyData: false,
        GetUserVirtualCurrency: false,
        PlayerStatisticNames: null,
        ProfileConstraints: null,
        TitleDataKeys: null,
        UserDataKeys: null,
        UserReadOnlyDataKeys: null,
      },
      PlayerSecret: null,
      TitleId: '20CA2',
      XboxToken: `XBL3.0 x=${xsts.userHash};${xsts.token}`,
    });
    const ticket = playfab?.data?.SessionTicket ?? playfab?.SessionTicket;
    if (!ticket) throw new AuthError('server', 'PlayFab n’a pas renvoyé de SessionTicket.');
    return String(ticket);
  }

  private async postJson(url: string, payload: Record<string, unknown>): Promise<Record<string, any> | null> {
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new AuthError('server', `${hostOf(url)} ${response.status} : ${text.slice(0, 160)}`);
    }
    return parseJson(text);
  }

  /**
   * Jeton XSTS pour une autre audience. Bedrock en demande deux : les Realms
   * (`pocket.realms`) pour l'API, et `multiplayer.minecraft.net` pour se faire
   * signer une chaîne d'identité et rejoindre le monde.
   */
  async xstsFor(relyingParty: string, account: Account): Promise<XBLToken> {
    if (!account.xblToken) {
      throw new AuthError('xbl', 'Jeton Xbox Live absent : reconnectez le compte Microsoft.');
    }
    const token = await this.xstsToken(account.xblToken, account.userHash, relyingParty);
    return { ...token, userHash: token.userHash || account.userHash };
  }

  /**
   * Profil Java Edition du compte connecté.
   *
   * Chaîne : XSTS (audience `api.minecraftservices.com`) →
   * `login_with_xbox` → jeton Minecraft → `/minecraft/profile`. C'est ce
   * jeton, et le nom/UUID officiels, qu'exige un serveur `online-mode=true`.
   * Un 403 ici signifie le plus souvent que Mojang n'a pas approuvé
   * l'application pour l'API, ou que le compte ne possède pas Java Edition.
   */
  async javaProfile(account: Account): Promise<JavaProfile> {
    const base = this.endpoints.minecraftServicesBase ?? DEFAULT_ENDPOINTS.minecraftServicesBase!;
    const xsts = await this.xstsFor(JAVA_RELYING_PARTY, account);
    const login = await this.postJson(`${base}/authentication/login_with_xbox`, {
      identityToken: `XBL3.0 x=${xsts.userHash};${xsts.token}`,
    });
    const accessToken = login?.access_token;
    if (!accessToken) {
      throw new AuthError('malformed', 'Les services Minecraft n’ont pas renvoyé de jeton Java.');
    }
    const headers = { accept: 'application/json', authorization: `Bearer ${accessToken}` };
    const profileResponse = await this.fetchImpl(`${base}/minecraft/profile`, { headers });
    const profileText = await profileResponse.text();
    if (!profileResponse.ok) {
      throw new AuthError(
        'java-profile',
        profileResponse.status === 404
          ? 'Ce compte Microsoft n’a pas de profil Java Edition : vérifiez qu’il possède le jeu.'
          : `Profil Java refusé (${profileResponse.status}) : ${profileText.slice(0, 160)}`,
        profileResponse.status,
      );
    }
    const profile = parseJson(profileText);
    if (!profile?.id || !profile?.name) {
      throw new AuthError('malformed', 'Profil Java incomplet (id ou nom absent).');
    }
    await this.checkJavaEntitlement(base, headers);
    return {
      id: String(profile.id),
      name: String(profile.name),
      accessToken: String(accessToken),
      expiresAt: Date.now() + Number(login?.expires_in ?? 86_400) * 1000,
    };
  }

  /** Possession de Java Edition, quand l'API veut bien répondre. */
  private async checkJavaEntitlement(base: string, headers: Record<string, string>): Promise<void> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${base}/entitlements/mcstore`, { headers });
    } catch {
      return; // un contrôle indisponible ne doit pas bloquer une session valide
    }
    if (!response.ok) return;
    const body = parseJson(await response.text());
    const items = Array.isArray(body?.items) ? body.items : null;
    if (items && items.length === 0) {
      throw new AuthError('java-entitlement', 'Ce compte Microsoft ne possède pas Minecraft Java Edition.');
    }
  }

  /**
   * Annonce la session au session server Mojang (`online-mode=true`).
   * Le serveur de jeu vérifiera ensuite avec `hasJoined` et la même
   * empreinte. Réponse attendue : 204 sans corps.
   */
  async joinJavaSession(profile: JavaProfile, serverHash: string): Promise<void> {
    const base = this.endpoints.sessionServerBase ?? DEFAULT_ENDPOINTS.sessionServerBase!;
    const response = await this.fetchImpl(`${base}/session/minecraft/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        accessToken: profile.accessToken,
        selectedProfile: profile.id.replace(/-/g, ''),
        serverId: serverHash,
      }),
    });
    if (response.ok) return;
    const text = await response.text();
    throw new AuthError(
      'java-join',
      response.status === 403
        ? 'Session Java refusée (403) : jeton expiré ou compte sans licence, reconnectez le compte Microsoft.'
        : `Session Java refusée (${response.status}) : ${text.slice(0, 160)}`,
      response.status,
    );
  }

  private async xboxLiveToken(msAccessToken: string): Promise<XBLToken> {
    const request = (ticket: string) =>
      this.tokenRequest(this.endpoints.xboxUserAuth, {
        Properties: {
          AuthMethod: 'RPS',
          SiteName: 'user.auth.xboxlive.com',
          RpsTicket: ticket,
        },
        RelyingParty: 'http://auth.xboxlive.com',
        TokenType: 'JWT',
      });

    // Live Connect accepte `d=` ; certains clients Azure/Entra exigent `t=`.
    // On ne bascule que sur un refus d'authentification, jamais sur un 429.
    try {
      return await request(`d=${msAccessToken}`);
    } catch (error) {
      if (!(error instanceof AuthError) || error.code !== 'server' || ![400, 401, 403].includes(error.status ?? 0)) {
        throw error;
      }
      return request(`t=${msAccessToken}`);
    }
  }

  private async xstsToken(
    userToken: string,
    userHash: string,
    relyingParty = `${this.endpoints.realmsBase}/`,
  ): Promise<XBLToken> {
    const token = await this.tokenRequest(
      this.endpoints.xsts,
      {
        Properties: { SandboxId: 'RETAIL', UserTokens: [userToken] },
        // Realms **Bedrock** : c'est cette audience qui autorise `pocket.realms`.
        RelyingParty: relyingParty,
        TokenType: 'JWT',
      },
      (body) => {
        // 2148916233 : aucun compte Xbox ; 2148916238 : compte enfant sans accord parental.
        if (body?.XErr === 2148916233) return 'Ce compte Microsoft n’a pas de profil Xbox : créez-en un sur xbox.com.';
        if (body?.XErr === 2148916238) return 'Compte enfant : un accord parental est nécessaire pour les Realms.';
        return null;
      },
    );
    if (!token.userHash) token.userHash = userHash;
    return token;
  }

  private async tokenRequest(
    url: string,
    payload: Record<string, unknown>,
    explain?: (body: Record<string, unknown> | null) => string | null,
  ): Promise<XBLToken> {
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    const body = parseJson(text);

    if (!response.ok) {
      const explanation = explain?.(body);
      throw new AuthError('server', explanation ?? `${hostOf(url)} ${response.status} : ${text.slice(0, 200)}`, response.status);
    }

    if (!body?.Token || typeof body.Token !== 'string') {
      throw new AuthError('malformed', `jeton absent de la réponse de ${hostOf(url)}`);
    }
    const xui = firstClaim(body);
    return {
      token: String(body.Token),
      userHash: String(xui.uhs ?? ''),
      gamertag: String(xui.gtg ?? ''),
      xuid: String(xui.xid ?? ''),
    };
  }
}

function firstClaim(body: Record<string, any>): Record<string, any> {
  const claims = body.DisplayClaims as { xui?: Record<string, any>[] } | undefined;
  return claims?.xui?.[0] ?? {};
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function parseJson(text: string): Record<string, any> | null {
  try {
    return text ? (JSON.parse(text) as Record<string, any>) : null;
  } catch {
    return null;
  }
}

/** Message lisible à partir du corps d'erreur de Microsoft, sans le bruit. */
function microsoftError(status: number, text: string): string {
  const body = parseJson(text);
  const detail = String(body?.error_description ?? body?.error ?? '').split('\n')[0];
  if (detail.includes('AADSTS700016')) {
    return 'Microsoft ne reconnaît pas cette application (AADSTS700016) : la demande de code doit partir de Live Connect.';
  }
  return detail ? `Microsoft ${status} : ${detail.slice(0, 200)}` : `Microsoft ${status}`;
}

function randomUuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    return (char === 'x' ? value : (value & 0x3) | 0x8).toString(16);
  });
}

function form(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
}
