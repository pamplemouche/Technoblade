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
}

export const MINECRAFT_CLIENT_ID = '00000000402b5328';

export const DEFAULT_ENDPOINTS: AuthEndpoints = {
  deviceCode: 'https://login.live.com/oauth20_connect.srf',
  token: 'https://login.live.com/oauth20_token.srf',
  xboxUserAuth: 'https://user.auth.xboxlive.com/user/authenticate',
  xsts: 'https://xsts.auth.xboxlive.com/xsts/authorize',
  realmsBase: 'https://pocket.realms.minecraft.net',
};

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

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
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
    const xsts = await this.xstsToken(xbl.token, xbl.userHash);
    return {
      gamertag: xsts.gamertag || xbl.gamertag,
      xuid: xsts.xuid || xbl.xuid,
      userHash: xsts.userHash,
      xstsToken: xsts.token,
      xblToken: xbl.token,
      refreshToken,
      obtainedAt: Date.now(),
    };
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

  private async xboxLiveToken(msAccessToken: string): Promise<XBLToken> {
    return this.tokenRequest(this.endpoints.xboxUserAuth, {
      Properties: {
        AuthMethod: 'RPS',
        SiteName: 'user.auth.xboxlive.com',
        RpsTicket: `d=${msAccessToken}`,
      },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT',
    });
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
      throw new AuthError('server', explanation ?? `${hostOf(url)} ${response.status} : ${text.slice(0, 200)}`);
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

function form(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
}
