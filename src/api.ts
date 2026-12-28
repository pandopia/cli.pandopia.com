import type {
  AccessTokenResponse,
  CatalogParamHistoryResponse,
  CatalogListResponse,
  CatalogObjectResponse,
  CatalogParamsResponse,
  CatalogSearchResponse,
  CatalogTypesResponse,
  LoginEnsureClientResponse,
  MultipleAccountUser,
  WhoIAmResponse,
} from './types';
import type { Prompt } from './prompt';
import { getAuthBaseUrl, getCatalogBaseUrl, normalizeServerInput } from './servers';
import { SessionStore } from './session';

export interface HttpResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }
) => Promise<HttpResponseLike>;

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly payload?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class AuthRequiredError extends Error {
  constructor(message = 'Exécutez pandopia login <email>') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

function encodeForm(data: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined && value !== '') {
      params.append(key, value);
    }
  }
  return params.toString();
}

function extractMessage(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') {
    return fallback;
  }

  const asRecord = payload as Record<string, unknown>;
  const errorValue = asRecord.error;
  if (typeof asRecord.message === 'string') {
    return asRecord.message;
  }
  if (typeof asRecord.error_description === 'string') {
    return asRecord.error_description;
  }
  if (typeof errorValue === 'string') {
    return errorValue;
  }
  if (errorValue && typeof errorValue === 'object') {
    const nested = errorValue as Record<string, unknown>;
    if (typeof nested.message === 'string') {
      return nested.message;
    }
  }
  return fallback;
}

function isCatalogRouteError(payload: unknown): boolean {
  const message = extractMessage(payload, '');
  return (
    message.includes('does not exist and was not trapped in __call()') ||
    message.includes('Invalid controller specified (catalog)')
  );
}

function extractUsers(payload: unknown): MultipleAccountUser[] {
  if (!payload || typeof payload !== 'object') {
    return [];
  }

  const root = payload as Record<string, unknown>;
  const direct = root.users;
  const nestedError =
    root.error && typeof root.error === 'object'
      ? (root.error as Record<string, unknown>).users
      : undefined;
  const nestedData =
    root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>).users
      : undefined;
  const candidate = direct || nestedError || nestedData;
  return Array.isArray(candidate) ? (candidate as MultipleAccountUser[]) : [];
}

function extractAccessToken(payload: AccessTokenResponse): string | undefined {
  return payload.access_token || payload.data?.access_token;
}

function extractRefreshToken(payload: AccessTokenResponse): string | undefined {
  return payload.refresh_token || payload.data?.refresh_token;
}

function looksLikeEmail(value: string): boolean {
  return value.includes('@');
}

function formatUserChoice(user: MultipleAccountUser): string {
  const parts: string[] = [];
  const organismeRef =
    typeof user.organismeRef === 'string' ? user.organismeRef.trim() : '';
  const name = typeof user.name === 'string' ? user.name.trim() : '';
  const email = typeof user.email === 'string' ? user.email.trim() : '';

  if (organismeRef) {
    parts.push(organismeRef);
  }

  if (name && !looksLikeEmail(name) && name !== organismeRef) {
    parts.push(name);
  }

  if (parts.length === 0) {
    if (name) {
      parts.push(name);
    }
    if (email && email !== name) {
      parts.push(email);
    }
  }

  if (user.id !== undefined) {
    parts.push(`id=${user.id}`);
  }

  return parts.length > 0 ? parts.join(' | ') : JSON.stringify(user);
}

export class PandopiaApiClient {
  constructor(
    private readonly fetchFn: FetchLike,
    private readonly sessionStore: SessionStore
  ) {}

  async login(
    server: string,
    email: string,
    password: string,
    prompt: Prompt
  ): Promise<{ server: string; email: string; userName?: string; organismeRef?: string }> {
    const normalized = normalizeServerInput(server);
    const authBase = getAuthBaseUrl(normalized);
    let selectedUserId: string | undefined;
    let selectedUser: MultipleAccountUser | undefined;
    let loginEnsure = await this.requestLoginEnsureClient({
      authBase,
      email,
      password,
    });

    if (loginEnsure.response.status === 300) {
      selectedUser = await this.promptForUser(loginEnsure.payload, prompt);
      selectedUserId = String(selectedUser.id);
      loginEnsure = await this.requestLoginEnsureClient({
        authBase,
        email,
        password,
        userId: selectedUserId,
      });
    }

    this.assertLoginEnsureOk(loginEnsure);

    let clientId = loginEnsure.payload?.data?.client_id;
    let clientSecret = loginEnsure.payload?.data?.client_secret;
    let userName = loginEnsure.payload?.data?.user?.name;
    let organismeRef =
      loginEnsure.payload?.data?.user?.organismeRef || selectedUser?.organismeRef;

    if (!clientId || !clientSecret) {
      throw new ApiError(
        'Missing client credentials in login response.',
        loginEnsure.response.status,
        loginEnsure.payload
      );
    }

    let tokenPayload = await this.requestAccessToken({
      authBase,
      clientId,
      clientSecret,
      email,
      password,
      userId: selectedUserId,
    });

    if (tokenPayload.response.status === 300) {
      selectedUser = await this.promptForUser(tokenPayload.payload, prompt);
      selectedUserId = String(selectedUser.id);
      loginEnsure = await this.requestLoginEnsureClient({
        authBase,
        email,
        password,
        userId: selectedUserId,
      });
      this.assertLoginEnsureOk(loginEnsure);

      clientId = loginEnsure.payload?.data?.client_id;
      clientSecret = loginEnsure.payload?.data?.client_secret;
      userName = loginEnsure.payload?.data?.user?.name;
      organismeRef =
        loginEnsure.payload?.data?.user?.organismeRef || selectedUser?.organismeRef;

      if (!clientId || !clientSecret) {
        throw new ApiError(
          'Missing client credentials in login response.',
          loginEnsure.response.status,
          loginEnsure.payload
        );
      }

      tokenPayload = await this.requestAccessToken({
        authBase,
        clientId,
        clientSecret,
        email,
        password,
        userId: selectedUserId,
      });
    }

    if (!tokenPayload.response.ok) {
      throw new ApiError(
        extractMessage(tokenPayload.payload, 'Token request failed.'),
        tokenPayload.response.status,
        tokenPayload.payload
      );
    }

    const accessToken = extractAccessToken(tokenPayload.payload);
    const refreshToken = extractRefreshToken(tokenPayload.payload);

    if (!accessToken) {
      throw new ApiError(
        'No access token received from Pandopia.',
        tokenPayload.response.status,
        tokenPayload.payload
      );
    }

    await this.sessionStore.saveLogin(normalized, {
      email,
      userName,
      organismeRef,
      accessToken,
      refreshToken,
      clientId,
      clientSecret,
    });

    const persisted = await this.sessionStore.getAuthState(normalized);
    if (!persisted.accessToken) {
      throw new ApiError(
        'Authenticated with Pandopia, but failed to persist the local session.',
        undefined,
        {
          server: normalized,
          email,
        }
      );
    }

    return {
      server: normalized,
      email,
      userName,
      organismeRef,
    };
  }

  async listTypes(server: string): Promise<CatalogTypesResponse> {
    return this.requestCatalog<CatalogTypesResponse>(server, '/types');
  }

  async search(
    server: string,
    query: Record<string, string[]>
  ): Promise<CatalogSearchResponse> {
    return this.requestCatalog<CatalogSearchResponse>(server, '/search', query);
  }

  async getParams(server: string, catalogType: string): Promise<CatalogParamsResponse> {
    return this.requestCatalog<CatalogParamsResponse>(
      server,
      `/${encodeURIComponent(catalogType)}/params`
    );
  }

  async listObjects(
    server: string,
    catalogType: string,
    query: Record<string, string[]>
  ): Promise<CatalogListResponse> {
    return this.requestCatalog<CatalogListResponse>(
      server,
      `/${encodeURIComponent(catalogType)}`,
      query
    );
  }

  async getObject(
    server: string,
    catalogType: string,
    objectId: string,
    query: Record<string, string[]>
  ): Promise<CatalogObjectResponse> {
    return this.requestCatalog<CatalogObjectResponse>(
      server,
      `/${encodeURIComponent(catalogType)}/${encodeURIComponent(objectId)}`,
      query
    );
  }

  async createObject(
    server: string,
    catalogType: string,
    fields: Record<string, string | boolean>
  ): Promise<CatalogObjectResponse> {
    const payload = await this.requestCatalog<CatalogObjectResponse>(
      server,
      `/${encodeURIComponent(catalogType)}`,
      undefined,
      { method: 'POST', body: JSON.stringify(fields) }
    );
    if (payload?.status !== 'ok' || !payload.data?.id) {
      throw new ApiError(`Création non confirmée. Vérifiez avec pandopia list ${catalogType} avant de réessayer.`);
    }
    return payload;
  }

  async updateObject(
    server: string,
    catalogType: string,
    objectId: string,
    fields: Record<string, string | boolean>
  ): Promise<CatalogObjectResponse> {
    const payload = await this.requestCatalog<CatalogObjectResponse>(
      server,
      `/${encodeURIComponent(catalogType)}/${encodeURIComponent(objectId)}`,
      undefined,
      { method: 'PUT', body: JSON.stringify(fields) }
    );
    if (payload?.status !== 'ok' || String(payload.data?.id) !== objectId) {
      throw new ApiError(`Modification non confirmée. Vérifiez avec pandopia get ${catalogType} ${objectId} avant de réessayer.`);
    }
    return payload;
  }

  async getHistory(
    server: string,
    catalogType: string,
    objectId: string,
    paramCode: string
  ): Promise<CatalogParamHistoryResponse> {
    return this.requestCatalog<CatalogParamHistoryResponse>(
      server,
      `/${encodeURIComponent(catalogType)}/${encodeURIComponent(objectId)}/${encodeURIComponent(paramCode)}`
    );
  }

  async listLogs(
    server: string,
    query: Record<string, string[]>
  ): Promise<CatalogListResponse> {
    return this.requestCatalog<CatalogListResponse>(server, '/logs', query);
  }

  async getWhoIAm(server: string): Promise<WhoIAmResponse> {
    return this.requestAuth<WhoIAmResponse>(server, '/whoiam');
  }

  async logout(server: string): Promise<void> {
    await this.sessionStore.clearServer(server);
  }

  private async requestLoginEnsureClient(input: {
    authBase: string;
    email: string;
    password: string;
    userId?: string;
  }): Promise<{ response: HttpResponseLike; payload: LoginEnsureClientResponse }> {
    return this.requestJson<LoginEnsureClientResponse>(
      `${input.authBase}/loginensureclient`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: encodeForm({
          email: input.email,
          password: input.password,
          userId: input.userId,
        }),
      }
    );
  }

  private async requestAccessToken(input: {
    authBase: string;
    clientId: string;
    clientSecret: string;
    email: string;
    password: string;
    userId?: string;
  }): Promise<{ response: HttpResponseLike; payload: AccessTokenResponse }> {
    return this.requestJson<AccessTokenResponse>(`${input.authBase}/accesstoken`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: encodeForm({
        grant_type: 'password',
        client_id: input.clientId,
        client_secret: input.clientSecret,
        username: input.email,
        password: input.password,
        userId: input.userId,
      }),
    });
  }

  private assertLoginEnsureOk(input: {
    response: HttpResponseLike;
    payload: LoginEnsureClientResponse;
  }): void {
    const loginStatus = (input.payload?.status || '').toString().toUpperCase();
    if (!input.response.ok || loginStatus !== 'OK') {
      throw new ApiError(
        extractMessage(input.payload, 'Authentication failed.'),
        input.response.status,
        input.payload
      );
    }
  }

  private async promptForUser(
    payload: unknown,
    prompt: Prompt
  ): Promise<MultipleAccountUser> {
    const users = extractUsers(payload).filter(
      (user) => user.id !== undefined && user.id !== null
    );
    if (users.length === 0) {
      throw new ApiError(
        extractMessage(payload, 'Multiple accounts were detected, but no account list was returned.'),
        300,
        payload
      );
    }

    const choice = await prompt.choose(
      'Multiple Pandopia accounts found. Select the account to use:',
      users.map((user) => ({
        label: formatUserChoice(user),
        value: String(user.id),
      }))
    );

    const selectedUser = users.find((user) => String(user.id) === String(choice.value));
    if (!selectedUser) {
      throw new ApiError(
        'Pandopia returned multiple accounts, but the selected account has no userId.',
        300,
        payload
      );
    }

    return selectedUser;
  }

  private async refreshToken(server: string): Promise<string | null> {
    const authState = await this.sessionStore.getAuthState(server);
    if (!authState.refreshToken || !authState.clientId || !authState.clientSecret) {
      return null;
    }

    const authBase = getAuthBaseUrl(authState.server);
    const result = await this.requestJson<AccessTokenResponse>(
      `${authBase}/refreshtoken`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: encodeForm({
          grant_type: 'refresh_token',
          refresh_token: authState.refreshToken,
          client_id: authState.clientId,
          client_secret: authState.clientSecret,
        }),
      }
    );

    if (!result.response.ok) {
      return null;
    }

    const accessToken = extractAccessToken(result.payload);
    if (!accessToken) {
      return null;
    }

    await this.sessionStore.updateTokens(authState.server, {
      accessToken,
      refreshToken: extractRefreshToken(result.payload) || authState.refreshToken,
    });

    return accessToken;
  }

  private async requestCatalog<T>(
    server: string,
    path: string,
    query?: Record<string, string[]>,
    write?: { method: 'POST' | 'PUT'; body: string }
  ): Promise<T> {
    const authState = await this.sessionStore.getAuthState(server);
    if (!authState.accessToken) {
      throw new AuthRequiredError();
    }

    const url = this.buildCatalogUrl(authState.server, path, query);
    const send = async (token: string) => {
      const headers = { Authorization: `Bearer ${token}` };
      if (write) {
        return this.requestJson<T>(url, {
          ...write,
          headers: { ...headers, 'Content-Type': 'application/json' },
        });
      }
      // L'ancienne route de secours est réservée aux lectures.
      const init = { method: 'GET', headers };
      const result = await this.requestJson<T>(url, init);
      if (result.response.status === 400 && isCatalogRouteError(result.payload)) {
        return this.requestJson<T>(this.buildCatalogUrl(authState.server, `/dispatch${path}`, query), init);
      }
      return result;
    };

    let result = await send(authState.accessToken);
    if (result.response.status === 401) {
      const refreshed = await this.refreshToken(authState.server);
      if (!refreshed) {
        throw new AuthRequiredError();
      }
      result = await send(refreshed);
    }

    if (!result.response.ok) {
      if (result.response.status === 401) {
        throw new AuthRequiredError();
      }
      throw new ApiError(
        extractMessage(result.payload, 'Pandopia API request failed.'),
        result.response.status,
        result.payload
      );
    }

    return result.payload;
  }

  private async requestAuth<T>(server: string, path: string): Promise<T> {
    const authState = await this.sessionStore.getAuthState(server);
    if (!authState.accessToken) {
      throw new AuthRequiredError();
    }

    const url = this.buildAuthUrl(authState.server, path);
    let token = authState.accessToken;
    let result = await this.requestJson<T>(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (result.response.status === 401) {
      const refreshed = await this.refreshToken(authState.server);
      if (!refreshed) {
        throw new AuthRequiredError();
      }

      token = refreshed;
      result = await this.requestJson<T>(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
    }

    if (!result.response.ok) {
      if (result.response.status === 401) {
        throw new AuthRequiredError();
      }
      throw new ApiError(
        extractMessage(result.payload, 'Pandopia API request failed.'),
        result.response.status,
        result.payload
      );
    }

    return result.payload;
  }

  private buildAuthUrl(server: string, path: string): string {
    return new URL(`${getAuthBaseUrl(server)}${path}`).toString();
  }

  private buildCatalogUrl(
    server: string,
    path: string,
    query?: Record<string, string[]>
  ): string {
    const url = new URL(`${getCatalogBaseUrl(server)}${path}`);
    for (const [key, values] of Object.entries(query || {})) {
      for (const value of values) {
        url.searchParams.append(key, value);
      }
    }
    return url.toString();
  }

  private async requestJson<T>(
    url: string,
    init: {
      method: string;
      headers?: Record<string, string>;
      body?: string;
    }
  ): Promise<{ response: HttpResponseLike; payload: T }> {
    const response = await this.fetchFn(url, init);
    const text = await response.text();
    let payload: T;

    if (text.trim() === '') {
      payload = {} as T;
    } else {
      try {
        payload = JSON.parse(text) as T;
      } catch {
        payload = { message: text } as T;
      }
    }

    return { response, payload };
  }
}
