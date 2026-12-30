import type { WhoIAmResponse, WhoIAmSummary, WriterLike } from './types';
import { FileConfigStore } from './config';
import { createSecretStore } from './secrets';
import {
  DEFAULT_OUTPUT_FORMAT,
  isOutputFormat,
  type OutputFormat,
} from './output-format';
import { SessionStore, type SessionAuthState } from './session';
import { TerminalPrompt, type Prompt } from './prompt';
import { PandopiaApiClient, ApiError, AuthRequiredError, type FetchLike } from './api';
import { normalizeServerInput } from './servers';
import {
  renderCommandUsage,
  renderHistory,
  renderJsonLines,
  renderPagination,
  renderParams,
  renderPrettyJson,
  renderRecord,
  renderRecords,
  renderRootHelp,
  renderTypes,
  renderWhoIAm,
  writeLine,
} from './format';
import { getCliVersion } from './version';

interface ParsedArguments {
  positionals: string[];
  reserved: Record<string, string | boolean>;
  passthrough: Record<string, string[]>;
  implicit?: Set<string>;
}

export interface CliDependencies {
  stdout: WriterLike;
  stderr: WriterLike;
  prompt: Prompt;
  interactive?: boolean;
  sessionStore: SessionStore;
  apiClient: PandopiaApiClient;
}

const RESERVED_FLAG_TYPES = {
  json: 'boolean',
  jsonl: 'boolean',
  md: 'boolean',
  server: 'value',
  page: 'value',
  'per-page': 'value',
  search: 'value',
  params: 'value',
  version: 'boolean',
} as const;

type ReservedFlagName = keyof typeof RESERVED_FLAG_TYPES;

function isReservedFlag(name: string): boolean {
  return Object.hasOwn(RESERVED_FLAG_TYPES, name.toLowerCase());
}

function expectsReservedFlagValue(name: string): boolean {
  const key = name.toLowerCase() as ReservedFlagName;
  return RESERVED_FLAG_TYPES[key] === 'value';
}

function addQueryValue(
  target: Record<string, string[]>,
  key: string,
  value: string
): void {
  if (!Object.hasOwn(target, key)) {
    Object.defineProperty(target, key, { value: [], writable: true, enumerable: true, configurable: true });
  }
  target[key].push(value);
}

export function parseArguments(argv: string[]): ParsedArguments {
  const positionals: string[] = [];
  const reserved: Record<string, string | boolean> = {};
  const passthrough: Record<string, string[]> = {};
  const implicit = new Set<string>();

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }

    const withoutPrefix = token.slice(2);
    const equalsIndex = withoutPrefix.indexOf('=');
    const rawKey =
      equalsIndex >= 0 ? withoutPrefix.slice(0, equalsIndex) : withoutPrefix;
    const inlineValue =
      equalsIndex >= 0 ? withoutPrefix.slice(equalsIndex + 1) : undefined;
    const reservedFlag = isReservedFlag(rawKey);

    let value = inlineValue;
    if (
      value === undefined &&
      argv[index + 1] &&
      !argv[index + 1].startsWith('--') &&
      (!reservedFlag || expectsReservedFlagValue(rawKey))
    ) {
      value = argv[index + 1];
      index += 1;
    }

    if (reservedFlag) {
      reserved[rawKey.toLowerCase()] = value === undefined ? true : value;
      continue;
    }

    if (value === undefined) implicit.add(rawKey);
    addQueryValue(passthrough, rawKey, value ?? 'true');
  }

  return {
    positionals,
    reserved,
    passthrough,
    ...(['create', 'update'].includes(positionals[0]) ? { implicit } : {}),
  };
}

function buildListQuery(parsed: ParsedArguments): Record<string, string[]> {
  const query: Record<string, string[]> = { ...parsed.passthrough };
  if (typeof parsed.reserved.page === 'string') {
    addQueryValue(query, 'page', parsed.reserved.page);
  }
  if (typeof parsed.reserved['per-page'] === 'string') {
    addQueryValue(query, 'perPage', parsed.reserved['per-page']);
  }
  if (typeof parsed.reserved.search === 'string') {
    addQueryValue(query, 'search', parsed.reserved.search);
  }
  if (typeof parsed.reserved.params === 'string') {
    addQueryValue(query, 'paramsList', parsed.reserved.params);
  }
  return query;
}

function buildGetQuery(parsed: ParsedArguments): Record<string, string[]> {
  const query: Record<string, string[]> = {};
  if (typeof parsed.reserved.params === 'string') {
    addQueryValue(query, 'paramsList', parsed.reserved.params);
  }
  return query;
}

function buildSearchQuery(parsed: ParsedArguments, searchText: string): Record<string, string[]> {
  const query: Record<string, string[]> = {};
  addQueryValue(query, 'q', searchText);
  if (parsed.passthrough.type?.[0]) {
    addQueryValue(query, 'type', parsed.passthrough.type[0]);
  }
  if (parsed.passthrough.searchMode?.[0]) {
    addQueryValue(query, 'searchMode', parsed.passthrough.searchMode[0]);
  }
  if (typeof parsed.reserved.page === 'string') {
    addQueryValue(query, 'page', parsed.reserved.page);
  }
  if (typeof parsed.reserved['per-page'] === 'string') {
    addQueryValue(query, 'perPage', parsed.reserved['per-page']);
  }
  return query;
}

async function resolveServer(sessionStore: SessionStore): Promise<string> {
  return sessionStore.getActiveServer();
}

function isFlagEnabled(value: string | boolean | undefined): boolean {
  if (value === true) {
    return true;
  }

  if (typeof value === 'string') {
    return !['false', '0', 'no', 'off'].includes(value.toLowerCase());
  }

  return false;
}

function getExplicitOutputFormat(parsed: ParsedArguments): OutputFormat | undefined {
  const requested = ([
    ['json', 'json'],
    ['jsonl', 'jsonl'],
    ['md', 'md'],
  ] as const)
    .filter(([flag]) => isFlagEnabled(parsed.reserved[flag]))
    .map(([, format]) => format);

  if (requested.length > 1) {
    throw new Error('Choisissez un seul format parmi --json, --jsonl ou --md.');
  }

  return requested[0];
}

async function resolveOutputFormat(
  parsed: ParsedArguments,
  sessionStore: SessionStore
): Promise<OutputFormat> {
  return getExplicitOutputFormat(parsed) || sessionStore.getDefaultFormat();
}

function renderOutput(input: {
  format: OutputFormat;
  markdown: string;
  jsonValue: unknown;
  jsonlValue?: unknown;
}): string {
  switch (input.format) {
    case 'json':
      return renderPrettyJson(input.jsonValue);
    case 'jsonl':
      return renderJsonLines(input.jsonlValue ?? input.jsonValue);
    case 'md':
    default:
      return input.markdown;
  }
}

function createDefaultFetch(): FetchLike {
  return async (input, init) => {
    const response = await fetch(input, init);
    return {
      ok: response.ok,
      status: response.status,
      text: () => response.text(),
    };
  };
}

export function createRuntimeDependencies(): CliDependencies {
  const sessionStore = new SessionStore(
    new FileConfigStore(),
    createSecretStore()
  );
  const prompt = new TerminalPrompt(process.stdin, process.stderr);
  const apiClient = new PandopiaApiClient(createDefaultFetch(), sessionStore);

  return {
    stdout: process.stdout,
    stderr: process.stderr,
    interactive: Boolean(process.stdin.isTTY),
    prompt,
    sessionStore,
    apiClient,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  return value as Record<string, unknown>;
}

function findFirstScalar(
  value: unknown,
  keys: string[],
  depth = 0,
  seen = new Set<unknown>()
): string | undefined {
  const record = asRecord(value);
  if (!record || depth > 4 || seen.has(record)) {
    return undefined;
  }

  seen.add(record);

  for (const key of keys) {
    const candidate = record[key];
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      return candidate.trim();
    }
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return String(candidate);
    }
  }

  for (const nested of Object.values(record)) {
    const found = findFirstScalar(nested, keys, depth + 1, seen);
    if (found) {
      return found;
    }
  }

  return undefined;
}

function buildWhoIAmSummary(input: {
  connected: boolean;
  server: string;
  cliVersion: string;
  defaultFormat: OutputFormat;
  authState: SessionAuthState;
  payload?: WhoIAmResponse;
}): WhoIAmSummary {
  return {
    connected: input.connected,
    server: normalizeServerInput(input.server),
    cliVersion: input.cliVersion,
    defaultFormat: input.defaultFormat,
    email:
      findFirstScalar(input.payload, ['email', 'mail']) || input.authState.email,
    organismeRef:
      findFirstScalar(input.payload, [
        'organismeRef',
        'organisationRef',
        'organizationRef',
        'orgaRef',
      ]) || input.authState.organismeRef,
    apiKeyId:
      findFirstScalar(input.payload, [
        'clientId',
        'client_id',
        'apiKeyId',
        'api_key_id',
      ]) || input.authState.clientId || undefined,
  };
}

function buildWhoIAmJsonOutput(
  summary: WhoIAmSummary,
  payload?: WhoIAmResponse
): Record<string, unknown> {
  if (!payload) {
    return {
      connected: summary.connected,
      server: summary.server,
      cliVersion: summary.cliVersion,
      defaultFormat: summary.defaultFormat,
      email: summary.email,
      organismeRef: summary.organismeRef,
      apiKeyId: summary.apiKeyId,
    };
  }

  return {
    ...payload,
    connected: summary.connected,
    server: summary.server,
    cliVersion: summary.cliVersion,
    defaultFormat: summary.defaultFormat,
  };
}

function isInvalidLoginError(error: unknown): boolean {
  if (!(error instanceof ApiError)) {
    return false;
  }

  const message = error.message.toLowerCase();
  if (error.status === 401) {
    return true;
  }

  return [
    'incorrect',
    'invalid credentials',
    'invalid password',
    'invalid username',
    'email or password',
    'email/password',
    'wrong password',
    'bad credentials',
    'mot de passe',
    'identifiant',
    'adresse email',
    'username or password',
  ].some((snippet) => message.includes(snippet));
}

function isMissingWhoIAmRouteError(error: unknown): boolean {
  if (!(error instanceof ApiError)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes('action "whoiam" does not exist') ||
    message.includes('does not exist and was not trapped in __call()')
  );
}

async function runLogin(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const server = await resolveServer(deps.sessionStore);
  const providedEmail = parsed.positionals[1];
  const email =
    providedEmail || (await deps.prompt.ask('Email: '));

  while (true) {
    const password = await deps.prompt.askHidden('Password: ');

    try {
      const result = await deps.apiClient.login(server, email, password, deps.prompt);
      writeLine(
        deps.stdout,
        `Connecté sur ${result.server}${result.userName ? ` en tant que ${result.userName}` : ''}.`
      );
      return 0;
    } catch (error) {
      if (isInvalidLoginError(error)) {
        writeLine(
          deps.stderr,
          `${(error as ApiError).message}. Saisissez à nouveau le mot de passe ou appuyez sur Ctrl+C pour annuler.`
        );
        continue;
      }
      throw error;
    }
  }
}

async function runTypes(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const server = await resolveServer(deps.sessionStore);
  const payload = await deps.apiClient.listTypes(server);
  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: renderTypes(payload.data),
      jsonValue: payload,
      jsonlValue: payload.data,
    })
  );
  return 0;
}

async function runWhoIAm(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const server = await resolveServer(deps.sessionStore);
  const authState = await deps.sessionStore.getAuthState(server);
  const [defaultFormat, cliVersion] = await Promise.all([
    deps.sessionStore.getDefaultFormat(),
    getCliVersion(),
  ]);
  let connected = !!authState.accessToken;
  let payload: WhoIAmResponse | undefined;

  if (connected) {
    try {
      payload = await deps.apiClient.getWhoIAm(server);
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        connected = false;
      } else if (isMissingWhoIAmRouteError(error)) {
        payload = undefined;
      } else {
        throw error;
      }
    }
  }

  const summary = buildWhoIAmSummary({
    connected,
    server,
    cliVersion,
    defaultFormat,
    authState,
    payload,
  });
  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: renderWhoIAm(summary),
      jsonValue: buildWhoIAmJsonOutput(summary, payload),
    })
  );
  return 0;
}

async function runSetServer(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const serverInput = parsed.positionals[1];
  if (!serverInput) {
    writeLine(deps.stderr, renderCommandUsage('setServer'));
    return 1;
  }

  const server = await deps.sessionStore.setActiveServer(serverInput);
  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: `Serveur actif défini sur ${server}.`,
      jsonValue: { status: 'ok', server },
    })
  );
  return 0;
}

async function runSetFormat(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const formatInput = parsed.positionals[1] || getExplicitOutputFormat(parsed);
  if (!formatInput || !isOutputFormat(formatInput)) {
    writeLine(deps.stderr, renderCommandUsage('setFormat'));
    return 1;
  }

  const defaultFormat = await deps.sessionStore.setDefaultFormat(
    formatInput || DEFAULT_OUTPUT_FORMAT
  );
  const effectiveFormat = getExplicitOutputFormat(parsed) || DEFAULT_OUTPUT_FORMAT;
  writeLine(
    deps.stdout,
    renderOutput({
      format: effectiveFormat,
      markdown: `Format par défaut défini sur ${defaultFormat}.`,
      jsonValue: { status: 'ok', defaultFormat },
    })
  );
  return 0;
}

async function runParams(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const catalogType = parsed.positionals[1];
  if (!catalogType) {
    writeLine(deps.stderr, renderCommandUsage('params'));
    return 1;
  }

  const server = await resolveServer(deps.sessionStore);
  const payload = await deps.apiClient.getParams(server, catalogType);
  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: renderParams(payload.data),
      jsonValue: payload,
      jsonlValue: payload.data,
    })
  );
  return 0;
}

async function runList(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const catalogType = parsed.positionals[1];
  if (!catalogType) {
    writeLine(deps.stderr, renderCommandUsage('list'));
    return 1;
  }

  const server = await resolveServer(deps.sessionStore);
  const payload = await deps.apiClient.listObjects(
    server,
    catalogType,
    buildListQuery(parsed)
  );
  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: [renderPagination(payload.pagination), '', renderRecords(payload.data)].join('\n'),
      jsonValue: payload,
      jsonlValue: payload.data,
    })
  );
  return 0;
}

async function runFind(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const catalogType = parsed.positionals[1];
  const searchText = parsed.positionals[2];
  if (!catalogType || !searchText) {
    writeLine(deps.stderr, renderCommandUsage('find'));
    return 1;
  }

  return runList(
    {
      ...parsed,
      reserved: {
        ...parsed.reserved,
        search: searchText,
      },
    },
    deps
  );
}

async function runSearch(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const searchText = parsed.positionals.slice(1).join(' ').trim();
  if (!searchText) {
    writeLine(deps.stderr, renderCommandUsage('search'));
    return 1;
  }

  const server = await resolveServer(deps.sessionStore);
  const payload = await deps.apiClient.search(server, buildSearchQuery(parsed, searchText));
  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: [renderPagination(payload.pagination), '', renderRecords(payload.data)].join('\n'),
      jsonValue: payload,
      jsonlValue: payload.data,
    })
  );
  return 0;
}

async function runGet(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const catalogType = parsed.positionals[1];
  const objectId = parsed.positionals[2];
  if (!catalogType || !objectId) {
    writeLine(deps.stderr, renderCommandUsage('get'));
    return 1;
  }

  const server = await resolveServer(deps.sessionStore);
  const payload = await deps.apiClient.getObject(
    server,
    catalogType,
    objectId,
    buildGetQuery(parsed)
  );
  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: renderRecord(payload.data),
      jsonValue: payload,
      jsonlValue: payload.data,
    })
  );
  return 0;
}

async function runCatalogWrite(
  command: 'create' | 'update',
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const [, catalogType, ...args] = parsed.positionals;
  const update = command === 'update';
  const operation = update ? 'modification' : 'création';
  if (parsed.passthrough.help) {
    writeLine(deps.stdout, renderCommandUsage(command));
    return 0;
  }
  const objectId = update ? args.shift() : undefined;
  if (!catalogType || (update && !objectId)) {
    writeLine(deps.stderr, renderCommandUsage(command));
    return 1;
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(catalogType)) {
    throw new Error('Type de catalogue invalide.');
  }
  if (objectId && (!/^[1-9]\d*$/.test(objectId) || !Number.isSafeInteger(Number(objectId)))) {
    throw new Error('L’identifiant doit être un entier positif.');
  }
  for (const assignment of args) {
    const separator = assignment.indexOf('=');
    if (separator <= 0) {
      throw new Error('Utilisez CHAMP=valeur et entourez les valeurs contenant des espaces de guillemets.');
    }
    addQueryValue(parsed.passthrough, assignment.slice(0, separator), assignment.slice(separator + 1));
  }
  if (catalogType === 'parameter' && Object.hasOwn(parsed.passthrough, 'isDBColumn')) {
    throw new Error('Le stockage en colonne exige le SQL puis un import CSV. Pour un paramètre sans colonne, omettez isDBColumn.');
  }
  if (update && Object.keys(parsed.passthrough).length === 0) {
    throw new Error('Indiquez au moins un champ à modifier avec CHAMP=valeur.');
  }
  for (const flag of Object.keys(parsed.reserved)) {
    if (!['json', 'jsonl', 'md'].includes(flag)) {
      throw new Error(`L’option --${flag} est interdite pour la ${operation}.`);
    }
  }

  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  const server = await resolveServer(deps.sessionStore);
  const { data } = await deps.apiClient.getParams(server, catalogType);
  const definitions = data?.params?.filter(
    (param) => update ? param.update === true : param.create === 'required' || param.create === 'optional'
  );
  if (!definitions?.length) {
    throw new Error(`La ${operation} est indisponible pour le type ${catalogType} avec ce compte sur ${server}.`);
  }
  for (const code of Object.keys(parsed.passthrough)) {
    if (!definitions.some((param) => param.code === code)) {
      throw new Error(`Le champ ${code} est interdit pour la ${operation}. Consultez pandopia params ${catalogType}.`);
    }
  }

  const fields: Record<string, string | boolean> = {};
  for (const { code, name, type, create, allowEmpty } of definitions) {
    const values = parsed.passthrough[code];
    if (!values && (update || create === 'optional')) continue;
    if (values?.length > 1 || (type !== 'bool' && parsed.implicit?.has(code))) {
      throw new Error(`Fournissez une seule valeur pour ${code}.`);
    }
    let value = values?.[0]?.trim();
    if (!values && deps.interactive) {
      value = await deps.prompt.ask(`${name} (${catalogType} sur ${server}) : `);
    }
    if (!value && !(update && allowEmpty === true && value === '')) {
      throw new Error(`Valeur manquante pour ${code}.`);
    }
    if (type === 'bool') {
      if (!['true', 'false', '1', '0'].includes(value)) {
        throw new Error(`${code} accepte true, false, 1 ou 0.`);
      }
      fields[code] = value === 'true' || value === '1';
    } else {
      fields[code] = value;
    }
  }

  const payload = objectId
    ? await deps.apiClient.updateObject(server, catalogType, objectId, fields)
    : await deps.apiClient.createObject(server, catalogType, fields);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: renderRecord(payload.data),
      jsonValue: payload,
      jsonlValue: payload.data,
    })
  );
  return 0;
}

async function runHistory(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const catalogType = parsed.positionals[1];
  const objectId = parsed.positionals[2];
  const paramCode = parsed.positionals[3];
  if (!catalogType || !objectId || !paramCode) {
    writeLine(deps.stderr, renderCommandUsage('history'));
    return 1;
  }

  const server = await resolveServer(deps.sessionStore);
  const payload = await deps.apiClient.getHistory(
    server,
    catalogType,
    objectId,
    paramCode
  );
  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: renderHistory(payload.data),
      jsonValue: payload,
      jsonlValue: payload.data,
    })
  );
  return 0;
}

async function runLogs(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const query = buildListQuery(parsed);
  const search = query.search?.[0]?.trim();
  const message = query.message?.[0]?.trim();
  const sessionId = query['session-id']?.[0]?.trim();
  const logCode = query['log-code']?.[0]?.trim();
  const hasAnyFilter = Object.keys(query).length > 0;
  const hasPreciseFilter =
    (search && search.length >= 3) ||
    (message && message.length >= 3) ||
    (sessionId && sessionId.length >= 4) ||
    (logCode && /^[1-9]\d*$/.test(logCode));

  if (!hasAnyFilter) {
    writeLine(deps.stdout, renderCommandUsage('logs'));
    return 0;
  }

  if (search !== undefined && search.length < 3) {
    writeLine(deps.stderr, 'Le filtre --search doit contenir au moins 3 caractères.');
    return 1;
  }

  if (message !== undefined && message.length < 3) {
    writeLine(deps.stderr, 'Le filtre --message doit contenir au moins 3 caractères.');
    return 1;
  }

  if (sessionId !== undefined && sessionId.length < 4) {
    writeLine(deps.stderr, 'Le filtre --session-id doit contenir au moins 4 caractères.');
    return 1;
  }

  if (logCode !== undefined && !/^[1-9]\d*$/.test(logCode)) {
    writeLine(deps.stderr, 'Le filtre --log-code doit être un entier strictement positif.');
    return 1;
  }

  if (!hasPreciseFilter) {
    writeLine(
      deps.stderr,
      'Recherche logs trop large: ajoutez au moins un filtre précis (--search, --message, --session-id ou --log-code).'
    );
    return 1;
  }

  const server = await resolveServer(deps.sessionStore);
  const payload = await deps.apiClient.listLogs(server, query);
  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: [renderPagination(payload.pagination), '', renderRecords(payload.data)].join('\n'),
      jsonValue: payload,
      jsonlValue: payload.data,
    })
  );
  return 0;
}

async function runLogout(
  parsed: ParsedArguments,
  deps: CliDependencies
): Promise<number> {
  const server = await resolveServer(deps.sessionStore);
  await deps.apiClient.logout(server);
  const normalizedServer = normalizeServerInput(server);
  const format = await resolveOutputFormat(parsed, deps.sessionStore);
  writeLine(
    deps.stdout,
    renderOutput({
      format,
      markdown: `Identifiants supprimés pour ${normalizedServer}.`,
      jsonValue: { status: 'ok', server: normalizedServer },
    })
  );
  return 0;
}

export async function runCli(
  argv: string[],
  providedDeps?: Partial<CliDependencies>
): Promise<number> {
  const runtime =
    providedDeps &&
    providedDeps.stdout &&
    providedDeps.stderr &&
    providedDeps.prompt &&
    providedDeps.sessionStore &&
    providedDeps.apiClient
      ? null
      : createRuntimeDependencies();
  const deps: CliDependencies = {
    ...(runtime || {}),
    ...providedDeps,
  } as CliDependencies;

  const parsed = parseArguments(argv);
  const command = parsed.positionals[0];

  try {
    if (parsed.reserved.server !== undefined) {
      writeLine(
        deps.stderr,
        'L\'option --server n\'est plus supportée. Utilisez "pandopia setServer <serveur>" à la place.'
      );
      return 1;
    }

    if (isFlagEnabled(parsed.reserved.version)) {
      writeLine(deps.stdout, await getCliVersion());
      return 0;
    }

    if (!command) {
      const status = await deps.sessionStore.getStatus();
      writeLine(deps.stdout, renderRootHelp(status));
      return 0;
    }

    switch (command) {
      case 'setServer':
      case 'setserver':
      case 'set-server':
        return await runSetServer(parsed, deps);
      case 'setFormat':
      case 'setformat':
      case 'set-format':
        return await runSetFormat(parsed, deps);
      case 'login':
        return await runLogin(parsed, deps);
      case 'logout':
        return await runLogout(parsed, deps);
      case 'whoiam':
      case 'whoami':
      case 'status':
        return await runWhoIAm(parsed, deps);
      case 'types':
        return await runTypes(parsed, deps);
      case 'params':
        return await runParams(parsed, deps);
      case 'list':
        return await runList(parsed, deps);
      case 'find':
        return await runFind(parsed, deps);
      case 'search':
        return await runSearch(parsed, deps);
      case 'get':
        return await runGet(parsed, deps);
      case 'create':
      case 'update':
        return await runCatalogWrite(command, parsed, deps);
      case 'history':
        return await runHistory(parsed, deps);
      case 'logs':
        return await runLogs(parsed, deps);
      case 'version':
        writeLine(deps.stdout, await getCliVersion());
        return 0;
      default:
        writeLine(deps.stderr, `Commande inconnue : ${command}`);
        writeLine(deps.stderr);
        writeLine(deps.stderr, renderRootHelp(await deps.sessionStore.getStatus()));
        return 1;
    }
  } catch (error) {
    if (error instanceof AuthRequiredError) {
      writeLine(deps.stderr, error.message);
      return 1;
    }

    if (error instanceof ApiError) {
      writeLine(deps.stderr, error.message);
      return 1;
    }

    if (error instanceof Error) {
      writeLine(deps.stderr, error.message);
      return 1;
    }

    writeLine(deps.stderr, String(error));
    return 1;
  }
}
