const test = require('node:test');
const assert = require('node:assert/strict');

const packageJson = require('../package.json');
const { runCli } = require('../dist/cli.js');
const { SessionStore } = require('../dist/session.js');
const { PandopiaApiClient } = require('../dist/api.js');
const { DEFAULT_SERVER } = require('../dist/servers.js');

class MemoryConfigStore {
  constructor(initialServer = DEFAULT_SERVER) {
    this.activeServer = initialServer;
    this.defaultFormat = 'md';
    this.profiles = {};
  }

  async getActiveServer() {
    return this.activeServer;
  }

  async setActiveServer(server) {
    this.activeServer = server;
  }

  async getDefaultFormat() {
    return this.defaultFormat;
  }

  async setDefaultFormat(format) {
    this.defaultFormat = format;
  }

  async getProfile(server) {
    return this.profiles[server];
  }

  async upsertProfile(server, patch) {
    this.profiles[server] = {
      ...(this.profiles[server] || {}),
      ...patch,
    };
  }

  async clearProfile(server) {
    delete this.profiles[server];
  }
}

class MemorySecretStore {
  constructor() {
    this.values = new Map();
  }

  key(server, name) {
    return `${server}::${name}`;
  }

  async get(server, name) {
    return this.values.get(this.key(server, name)) ?? null;
  }

  async set(server, name, value) {
    this.values.set(this.key(server, name), value);
  }

  async delete(server, name) {
    this.values.delete(this.key(server, name));
  }
}

class MockPrompt {
  constructor({ answers = [], hiddenAnswers = [], choices = [] } = {}) {
    this.answers = [...answers];
    this.hiddenAnswers = [...hiddenAnswers];
    this.choices = [...choices];
    this.lastQuestion = null;
    this.lastOptions = null;
  }

  async ask() {
    return this.answers.shift() ?? '';
  }

  async askHidden() {
    return this.hiddenAnswers.shift() ?? '';
  }

  async choose(_question, options) {
    this.lastQuestion = _question;
    this.lastOptions = options;
    const selected = this.choices.shift();
    if (selected === undefined) {
      return options[0];
    }
    const match = options.find((option) => option.value === selected);
    return match || options[0];
  }
}

function createResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return body === undefined ? '' : JSON.stringify(body);
    },
  };
}

function createWriters() {
  let stdout = '';
  let stderr = '';
  return {
    stdout: {
      write(chunk) {
        stdout += String(chunk);
      },
    },
    stderr: {
      write(chunk) {
        stderr += String(chunk);
      },
    },
    readStdout() {
      return stdout;
    },
    readStderr() {
      return stderr;
    },
  };
}

function createRuntime({ fetchImpl, prompt } = {}) {
  const config = new MemoryConfigStore();
  const secrets = new MemorySecretStore();
  const sessionStore = new SessionStore(config, secrets);
  const calls = [];
  const fetchFn =
    fetchImpl ||
    (async (url, init) => {
      calls.push({ url, init });
      throw new Error(`Unexpected fetch: ${url}`);
    });
  const apiClient = new PandopiaApiClient(
    async (url, init) => {
      calls.push({ url, init });
      return fetchFn(url, init, calls.length - 1);
    },
    sessionStore
  );
  const writers = createWriters();
  return {
    config,
    secrets,
    sessionStore,
    apiClient,
    prompt: prompt || new MockPrompt(),
    calls,
    ...writers,
  };
}

test('pandopia with no args shows help and status', async () => {
  const runtime = createRuntime();
  const exitCode = await runCli([], runtime);

  assert.equal(exitCode, 0);
  assert.match(runtime.readStdout(), /CLI catalogue Pandopia/);
  assert.match(runtime.readStdout(), /Serveur actif : https:\/\/app\.pandopia\.com/);
  assert.match(runtime.readStdout(), /Statut de connexion : non connecté/);
  assert.match(runtime.readStdout(), /Format par défaut : md/);
  assert.match(runtime.readStdout(), /pandopia setServer <serveur>/);
  assert.match(runtime.readStdout(), /pandopia setFormat <format>/);
  assert.match(runtime.readStdout(), /pandopia history <catalogType> <objectId> <paramCode>/);
  assert.match(runtime.readStdout(), /pandopia --version/);
  assert.match(runtime.readStdout(), /pandopia find <catalogType> <text> \[flags\]/);
  assert.match(runtime.readStdout(), /pandopia search <text> \[--type TYPE\]/);
  assert.match(runtime.readStdout(), /pandopia logs \[flags\]/);
});

test('missing args show usage for list, get, and params', async () => {
  {
    const runtime = createRuntime();
    const exitCode = await runCli(['list'], runtime);
    assert.equal(exitCode, 1);
    assert.match(runtime.readStderr(), /pandopia list <catalogType>/);
  }

  {
    const runtime = createRuntime();
    const exitCode = await runCli(['get', 'diag_dpereglementaire'], runtime);
    assert.equal(exitCode, 1);
    assert.match(runtime.readStderr(), /pandopia get <catalogType> <objectId>/);
  }

  {
    const runtime = createRuntime();
    const exitCode = await runCli(['params'], runtime);
    assert.equal(exitCode, 1);
    assert.match(runtime.readStderr(), /pandopia params <catalogType>/);
  }

  {
    const runtime = createRuntime();
    const exitCode = await runCli(['history', 'diag_dpereglementaire'], runtime);
    assert.equal(exitCode, 1);
    assert.match(runtime.readStderr(), /pandopia history <catalogType> <objectId> <paramCode>/);
  }

  {
    const runtime = createRuntime();
    const exitCode = await runCli(['find', 'diag_dpereglementaire'], runtime);
    assert.equal(exitCode, 1);
    assert.match(runtime.readStderr(), /pandopia find <catalogType> <text>/);
  }

  {
    const runtime = createRuntime();
    const exitCode = await runCli(['search'], runtime);
    assert.equal(exitCode, 1);
    assert.match(runtime.readStderr(), /pandopia search <text>/);
  }
});

test('logs forwards reserved and passthrough query params', async () => {
  const runtime = createRuntime({
    fetchImpl: async (url) => {
      assert.match(
        url,
        /\/api\/catalog\/logs\?date=2026-04-29&session-id=abc123&log-level=error&file-type=pdf&page=2&perPage=50&search=timeout/
      );
      return createResponse(200, {
        status: 'ok',
        pagination: { page: 2, perPage: 50, nbPages: 3, totalNb: 120 },
        data: [
          {
            date: '2026-04-29',
            sessionId: 'abc123',
            level: 'error',
            fileType: 'pdf',
            message: 'timeout',
          },
        ],
      });
    },
  });

  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'admin@pandopia.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  const exitCode = await runCli(
    [
      'logs',
      '--date',
      '2026-04-29',
      '--session-id',
      'abc123',
      '--page',
      '2',
      '--per-page',
      '50',
      '--search',
      'timeout',
      '--log-level',
      'error',
      '--file-type',
      'pdf',
    ],
    runtime
  );

  assert.equal(exitCode, 0);
  assert.match(runtime.readStdout(), /Page 2 \/ 3 \| par page 50 \| total 120/);
  assert.match(runtime.readStdout(), /\| date \| sessionId \| level \| fileType \| message \|/);
  assert.match(runtime.readStdout(), /\| 2026-04-29 \| abc123 \| error \| pdf \| timeout \|/);
});

test('logs without filters shows the parameter recap and does not call the API', async () => {
  const runtime = createRuntime();

  const exitCode = await runCli(['logs'], runtime);

  assert.equal(exitCode, 0);
  assert.match(runtime.readStdout(), /# Logs production/);
  assert.match(runtime.readStdout(), /Règle de sécurité/);
  assert.equal(runtime.calls.length, 0);
});

test('logs rejects broad searches without a precise filter', async () => {
  const runtime = createRuntime();
  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'admin@pandopia.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  const exitCode = await runCli(['logs', '--date', '2026-04-29'], runtime);

  assert.equal(exitCode, 1);
  assert.match(runtime.readStderr(), /Recherche logs trop large/);
  assert.equal(runtime.calls.length, 0);
});

test('logs validates precise filters before calling the API', async () => {
  const runtime = createRuntime();
  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'admin@pandopia.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  {
    const exitCode = await runCli(['logs', '--search', 'ab'], runtime);
    assert.equal(exitCode, 1);
    assert.match(runtime.readStderr(), /--search doit contenir au moins 3 caractères/);
  }

  {
    const exitCode = await runCli(['logs', '--message', 'ok'], runtime);
    assert.equal(exitCode, 1);
    assert.match(runtime.readStderr(), /--message doit contenir au moins 3 caractères/);
  }

  {
    const exitCode = await runCli(['logs', '--session-id', 'abc'], runtime);
    assert.equal(exitCode, 1);
    assert.match(runtime.readStderr(), /--session-id doit contenir au moins 4 caractères/);
  }

  {
    const exitCode = await runCli(['logs', '--log-code', '0'], runtime);
    assert.equal(exitCode, 1);
    assert.match(runtime.readStderr(), /--log-code doit être un entier strictement positif/);
  }

  assert.equal(runtime.calls.length, 0);
});

test('--version and version print the package version', async () => {
  {
    const runtime = createRuntime();
    const exitCode = await runCli(['--version'], runtime);
    assert.equal(exitCode, 0);
    assert.equal(runtime.readStdout(), `${packageJson.version}\n`);
  }

  {
    const runtime = createRuntime();
    const exitCode = await runCli(['version'], runtime);
    assert.equal(exitCode, 0);
    assert.equal(runtime.readStdout(), `${packageJson.version}\n`);
  }
});

test('unauthenticated catalog command returns a clean error instead of a stack trace', async () => {
  const runtime = createRuntime();
  const exitCode = await runCli(['types'], runtime);

  assert.equal(exitCode, 1);
  assert.equal(runtime.readStdout(), '');
  assert.equal(runtime.readStderr(), 'Exécutez pandopia login <email>\n');
});

test('login stores credentials after loginensureclient and accesstoken', async () => {
  const runtime = createRuntime({
    prompt: new MockPrompt({ hiddenAnswers: ['secret-password'] }),
    fetchImpl: async (url) => {
      if (url.endsWith('/api/auth/loginensureclient')) {
        return createResponse(200, {
          status: 'OK',
          data: {
            client_id: 'client-id',
            client_secret: 'client-secret',
            user: { name: 'Cyril Bele' },
          },
        });
      }

      if (url.endsWith('/api/auth/accesstoken')) {
        return createResponse(200, {
          access_token: 'access-token',
          refresh_token: 'refresh-token',
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const exitCode = await runCli(['login', 'cyril.bele@gmail.com'], runtime);

  assert.equal(exitCode, 0);
  assert.equal(
    await runtime.secrets.get(DEFAULT_SERVER, 'access_token'),
    'access-token'
  );
  assert.equal(
    await runtime.secrets.get(DEFAULT_SERVER, 'refresh_token'),
    'refresh-token'
  );
  assert.equal(
    await runtime.secrets.get(DEFAULT_SERVER, 'client_id'),
    'client-id'
  );
  assert.equal(
    await runtime.secrets.get(DEFAULT_SERVER, 'client_secret'),
    'client-secret'
  );
  assert.equal(runtime.config.profiles[DEFAULT_SERVER].email, 'cyril.bele@gmail.com');
  assert.match(runtime.readStdout(), /Connecté sur https:\/\/app\.pandopia\.com en tant que Cyril Bele/);
});

test('login re-prompts for password when credentials are incorrect', async () => {
  const runtime = createRuntime({
    prompt: new MockPrompt({
      hiddenAnswers: ['wrong-password', 'secret-password'],
    }),
    fetchImpl: async (url, init, callIndex) => {
      if (url.endsWith('/api/auth/loginensureclient') && callIndex === 0) {
        assert.match(init.body, /password=wrong-password/);
        return createResponse(401, {
          status: 'KO',
          error: {
            message: 'Email or password incorrect',
          },
        });
      }

      if (url.endsWith('/api/auth/loginensureclient') && callIndex === 1) {
        assert.match(init.body, /password=secret-password/);
        return createResponse(200, {
          status: 'OK',
          data: {
            client_id: 'client-id',
            client_secret: 'client-secret',
            user: { name: 'Cyril Bele' },
          },
        });
      }

      if (url.endsWith('/api/auth/accesstoken') && callIndex === 2) {
        assert.match(init.body, /password=secret-password/);
        return createResponse(200, {
          access_token: 'access-token',
          refresh_token: 'refresh-token',
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const exitCode = await runCli(['login', 'cyril.bele@gmail.com'], runtime);

  assert.equal(exitCode, 0);
  assert.equal(
    await runtime.secrets.get(DEFAULT_SERVER, 'access_token'),
    'access-token'
  );
  assert.match(
    runtime.readStderr(),
    /Email or password incorrect\. Saisissez à nouveau le mot de passe ou appuyez sur Ctrl\+C pour annuler\./
  );
});

test('login retries with selected userId on multiple accounts', async () => {
  const runtime = createRuntime({
    prompt: new MockPrompt({
      hiddenAnswers: ['secret-password'],
      choices: ['42'],
    }),
    fetchImpl: async (url, init, callIndex) => {
      if (url.endsWith('/api/auth/loginensureclient')) {
        return createResponse(200, {
          status: 'OK',
          data: {
            client_id: 'client-id',
            client_secret: 'client-secret',
          },
        });
      }

      if (url.endsWith('/api/auth/accesstoken') && callIndex === 1) {
        return createResponse(300, {
          users: [
            { id: '41', name: 'Account A', email: 'a@example.com' },
            { id: '42', name: 'Account B', email: 'b@example.com' },
          ],
        });
      }

      if (url.endsWith('/api/auth/loginensureclient') && callIndex === 2) {
        assert.match(init.body, /userId=42/);
        return createResponse(200, {
          status: 'OK',
          data: {
            client_id: 'client-id',
            client_secret: 'client-secret',
          },
        });
      }

      if (url.endsWith('/api/auth/accesstoken') && callIndex === 3) {
        assert.match(init.body, /userId=42/);
        return createResponse(200, {
          access_token: 'access-token',
          refresh_token: 'refresh-token',
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const exitCode = await runCli(['login', 'cyril.bele@gmail.com'], runtime);

  assert.equal(exitCode, 0);
  assert.equal(
    await runtime.secrets.get(DEFAULT_SERVER, 'access_token'),
    'access-token'
  );
});

test('login retries loginensureclient with selected userId on multiple accounts', async () => {
  const runtime = createRuntime({
    prompt: new MockPrompt({
      hiddenAnswers: ['secret-password'],
      choices: ['42'],
    }),
    fetchImpl: async (url, init, callIndex) => {
      if (url.endsWith('/api/auth/loginensureclient') && callIndex === 0) {
        return createResponse(300, {
          status: 'KO',
          error: { code: 300, message: 'MultipleAccounts' },
          users: [
            { id: '41', name: 'Account A', email: 'a@example.com' },
            { id: '42', name: 'Account B', email: 'b@example.com' },
          ],
        });
      }

      if (url.endsWith('/api/auth/loginensureclient') && callIndex === 1) {
        assert.match(init.body, /userId=42/);
        return createResponse(200, {
          status: 'OK',
          data: {
            client_id: 'client-id',
            client_secret: 'client-secret',
            user: { name: 'Account B' },
          },
        });
      }

      if (url.endsWith('/api/auth/accesstoken') && callIndex === 2) {
        assert.match(init.body, /userId=42/);
        return createResponse(200, {
          access_token: 'access-token',
          refresh_token: 'refresh-token',
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const exitCode = await runCli(['login', 'admin@pandopia.com'], runtime);

  assert.equal(exitCode, 0);
  assert.equal(
    await runtime.secrets.get(DEFAULT_SERVER, 'access_token'),
    'access-token'
  );
  assert.match(runtime.readStdout(), /Connecté sur https:\/\/app\.pandopia\.com en tant que Account B/);
});

test('multiple account prompt omits the repeated email from account labels', async () => {
  const prompt = new MockPrompt({
    hiddenAnswers: ['secret-password'],
    choices: ['23'],
  });
  const runtime = createRuntime({
    prompt,
    fetchImpl: async (url, init, callIndex) => {
      if (url.endsWith('/api/auth/loginensureclient') && callIndex === 0) {
        return createResponse(300, {
          status: 'KO',
          error: { code: 300, message: 'MultipleAccounts' },
          users: [
            {
              id: '1',
              name: 'admin@pandopia.com',
              email: 'admin@pandopia.com',
              organismeRef: 'pandopia',
            },
            {
              id: '23',
              name: 'admin@pandopia.com',
              email: 'admin@pandopia.com',
              organismeRef: 'francehabitation',
            },
          ],
        });
      }

      if (url.endsWith('/api/auth/loginensureclient') && callIndex === 1) {
        assert.match(init.body, /userId=23/);
        return createResponse(200, {
          status: 'OK',
          data: {
            client_id: 'client-id',
            client_secret: 'client-secret',
            user: { name: 'Admin Application' },
          },
        });
      }

      if (url.endsWith('/api/auth/accesstoken') && callIndex === 2) {
        assert.match(init.body, /userId=23/);
        return createResponse(200, {
          access_token: 'access-token',
          refresh_token: 'refresh-token',
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const exitCode = await runCli(['login', 'admin@pandopia.com'], runtime);

  assert.equal(exitCode, 0);
  assert.deepEqual(
    prompt.lastOptions.map((option) => option.label),
    ['pandopia | id=1', 'francehabitation | id=23']
  );
});

test('401 on catalog request refreshes token once and retries', async () => {
  const runtime = createRuntime({
    fetchImpl: async (url, init, callIndex) => {
      if (url.endsWith('/api/catalog/types') && callIndex === 0) {
        assert.equal(init.headers.Authorization, 'Bearer old-access');
        return createResponse(401, {
          status: 'ko',
          error: { message: 'not authenticated' },
        });
      }

      if (url.endsWith('/api/auth/refreshtoken')) {
        return createResponse(200, {
          access_token: 'new-access',
          refresh_token: 'new-refresh',
        });
      }

      if (url.endsWith('/api/catalog/types') && callIndex === 2) {
        assert.equal(init.headers.Authorization, 'Bearer new-access');
        return createResponse(200, {
          status: 'ok',
          data: [{ type: 'diag_dpereglementaire', objectName: 'Diagnostic DPE' }],
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'cyril.bele@gmail.com',
    accessToken: 'old-access',
    refreshToken: 'old-refresh',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  const exitCode = await runCli(['types'], runtime);

  assert.equal(exitCode, 0);
  assert.equal(
    await runtime.secrets.get(DEFAULT_SERVER, 'access_token'),
    'new-access'
  );
  assert.equal(
    await runtime.secrets.get(DEFAULT_SERVER, 'refresh_token'),
    'new-refresh'
  );
  assert.match(runtime.readStdout(), /diag_dpereglementaire/);
});

test('logout clears only the active server profile', async () => {
  const runtime = createRuntime();
  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'app@example.com',
    accessToken: 'app-token',
    refreshToken: 'app-refresh',
    clientId: 'app-client',
    clientSecret: 'app-secret',
  });
  await runtime.sessionStore.saveLogin('https://test.pandopia.com', {
    email: 'test@example.com',
    accessToken: 'test-token',
    refreshToken: 'test-refresh',
    clientId: 'test-client',
    clientSecret: 'test-secret',
  });
  await runtime.sessionStore.setActiveServer(DEFAULT_SERVER);

  const exitCode = await runCli(['logout'], runtime);

  assert.equal(exitCode, 0);
  assert.equal(await runtime.secrets.get(DEFAULT_SERVER, 'access_token'), null);
  assert.equal(
    await runtime.secrets.get('https://test.pandopia.com', 'access_token'),
    'test-token'
  );
  assert.equal(runtime.config.profiles[DEFAULT_SERVER], undefined);
  assert.equal(runtime.config.profiles['https://test.pandopia.com'].email, 'test@example.com');
});

test('list forwards reserved and passthrough query params with preserved casing', async () => {
  const runtime = createRuntime({
    fetchImpl: async (url) => {
      assert.match(
        url,
        /\/api\/catalog\/diag_dpereglementaire\?DIAG_STATUS=valide&organismeRef=lmh_6&page=2&perPage=5&search=logement&paramsList=DIAG_STATUS%2CDIAG_DPE_ETIQUETTEDPE/
      );
      return createResponse(200, {
        status: 'ok',
        pagination: { page: 2, perPage: 5, nbPages: 3, totalNb: 12 },
        data: [{ id: 1235, DIAG_STATUS: 'valide', organismeRef: 'lmh_6' }],
      });
    },
  });

  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'cyril.bele@gmail.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  const exitCode = await runCli(
    [
      'list',
      'diag_dpereglementaire',
      '--DIAG_STATUS=valide',
      '--organismeRef',
      'lmh_6',
      '--page',
      '2',
      '--per-page',
      '5',
      '--search',
      'logement',
      '--params',
      'DIAG_STATUS,DIAG_DPE_ETIQUETTEDPE',
    ],
    runtime
  );

  assert.equal(exitCode, 0);
  assert.match(runtime.readStdout(), /Page 2 \/ 3 \| par page 5 \| total 12/);
  assert.match(runtime.readStdout(), /\| id \| DIAG_STATUS \| organismeRef \|/);
  assert.match(runtime.readStdout(), /\| 1235 \| valide \| lmh_6 \|/);
});

test('find aliases list with search and preserves additional filters', async () => {
  const runtime = createRuntime({
    fetchImpl: async (url) => {
      assert.match(
        url,
        /\/api\/catalog\/diag_dpereglementaire\?organismeRef=lmh_6&search=lmh/
      );
      return createResponse(200, {
        status: 'ok',
        pagination: { page: 1, perPage: 10, nbPages: 1, totalNb: 1 },
        data: [{ id: 1235, organismeRef: 'lmh_6', DIAG_STATUS: 'valide' }],
      });
    },
  });

  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'admin@pandopia.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  const exitCode = await runCli(
    ['find', 'diag_dpereglementaire', 'lmh', '--organismeRef=lmh_6'],
    runtime
  );

  assert.equal(exitCode, 0);
  assert.match(runtime.readStdout(), /Page 1 \/ 1 \| par page 10 \| total 1/);
  assert.match(runtime.readStdout(), /\| id \| organismeRef \| DIAG_STATUS \|/);
  assert.match(runtime.readStdout(), /\| 1235 \| lmh_6 \| valide \|/);
});

test('search transmet le type, la pagination et une expression avec espaces', async () => {
  const runtime = createRuntime({
    fetchImpl: async (url) => {
      const requestUrl = new URL(url);
      assert.equal(requestUrl.pathname, '/api/catalog/search');
      assert.equal(requestUrl.searchParams.get('q'), 'diagnostics validés');
      assert.equal(requestUrl.searchParams.get('type'), 'diag');
      assert.equal(requestUrl.searchParams.get('page'), '2');
      assert.equal(requestUrl.searchParams.get('perPage'), '5');
      assert.equal(requestUrl.searchParams.get('searchMode'), 'souple');
      return createResponse(200, {
        status: 'ok',
        pagination: { page: 2, perPage: 5, nbPages: 3, totalNb: 11 },
        data: [{ type: 'diag', id: 1235, score: 0.91, name: 'Diagnostic validé' }],
      });
    },
  });

  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'admin@pandopia.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  const exitCode = await runCli(
    [
      'search',
      'diagnostics validés',
      '--type=diag',
      '--searchMode=souple',
      '--page',
      '2',
      '--per-page=5',
    ],
    runtime
  );

  assert.equal(exitCode, 0);
  assert.match(runtime.readStdout(), /Page 2 \/ 3 \| par page 5 \| total 11/);
  assert.match(runtime.readStdout(), /\| diag \| 1235 \| 0.91 \| Diagnostic validé \|/);
});

test('search conserve aussi plusieurs mots non regroupés par le shell et produit du jsonl', async () => {
  const runtime = createRuntime({
    fetchImpl: async (url) => {
      const requestUrl = new URL(url);
      assert.equal(requestUrl.pathname, '/api/catalog/search');
      assert.equal(requestUrl.searchParams.get('q'), 'diagnostics validés');
      assert.equal(requestUrl.searchParams.get('searchMode'), null);
      return createResponse(200, {
        status: 'ok',
        pagination: { page: 1, perPage: 10, nbPages: 1, totalNb: 1 },
        data: [{ type: 'diag', id: 1235, score: 1 }],
      });
    },
  });

  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'admin@pandopia.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  const exitCode = await runCli(['search', 'diagnostics', 'validés', '--jsonl'], runtime);

  assert.equal(exitCode, 0);
  assert.equal(runtime.readStdout(), '{"type":"diag","id":1235,"score":1}\n');
});

test('catalog commands retry on the dispatch route when the live route is misconfigured', async () => {
  const runtime = createRuntime({
    fetchImpl: async (url, init, callIndex) => {
      if (url.endsWith('/api/catalog/types') && callIndex === 0) {
        return createResponse(400, {
          status: 'KO',
          error: {
            message: 'Action "types" does not exist and was not trapped in __call()',
          },
        });
      }

      if (url.endsWith('/api/catalog/dispatch/types') && callIndex === 1) {
        assert.equal(init.headers.Authorization, 'Bearer access-token');
        return createResponse(200, {
          status: 'ok',
          data: [{ type: 'diag_dpereglementaire', objectName: 'Diagnostic DPE' }],
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'cyril.bele@gmail.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  const exitCode = await runCli(['types'], runtime);

  assert.equal(exitCode, 0);
  assert.match(runtime.readStdout(), /diag_dpereglementaire/);
});

test('status reports not connected without requiring login', async () => {
  const runtime = createRuntime();
  const exitCode = await runCli(['status'], runtime);

  assert.equal(exitCode, 0);
  assert.match(runtime.readStdout(), /Connecté : non/);
  assert.match(runtime.readStdout(), /Serveur : https:\/\/app\.pandopia\.com/);
  assert.match(runtime.readStdout(), new RegExp(`Version CLI : ${packageJson.version}`));
  assert.match(runtime.readStdout(), /Format par défaut : md/);
  assert.match(runtime.readStdout(), /Email : inconnu/);
  assert.equal(runtime.readStderr(), '');
});

test('whoiam uses the auth endpoint and status is an alias', async () => {
  const runtime = createRuntime({
    fetchImpl: async (url, init) => {
      if (url.endsWith('/api/auth/whoiam')) {
        assert.equal(init.headers.Authorization, 'Bearer access-token');
        return createResponse(200, {
          status: 'ok',
          data: {
            email: 'admin@pandopia.com',
            organismeRef: 'francehabitation',
            clientId: 23,
          },
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'admin@pandopia.com',
    organismeRef: 'pandopia',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  const exitCode = await runCli(['status'], runtime);

  assert.equal(exitCode, 0);
  assert.match(runtime.readStdout(), /Connecté : oui/);
  assert.match(runtime.readStdout(), /Serveur : https:\/\/app\.pandopia\.com/);
  assert.match(runtime.readStdout(), new RegExp(`Version CLI : ${packageJson.version}`));
  assert.match(runtime.readStdout(), /Format par défaut : md/);
  assert.match(runtime.readStdout(), /Email : admin@pandopia\.com/);
  assert.match(runtime.readStdout(), /Organisation : francehabitation/);
  assert.match(runtime.readStdout(), /Identifiant de clé API : 23/);
});

test('setServer updates the active server without requiring login', async () => {
  const runtime = createRuntime();

  const exitCode = await runCli(['setServer', 'test'], runtime);

  assert.equal(exitCode, 0);
  assert.equal(await runtime.sessionStore.getActiveServer(), 'https://test.pandopia.com');
  assert.equal(runtime.readStdout(), 'Serveur actif défini sur https://test.pandopia.com.\n');
  assert.equal(runtime.readStderr(), '');
});

test('setFormat persists the default format and status exposes it', async () => {
  const runtime = createRuntime();

  const exitCode = await runCli(['setFormat', 'jsonl'], runtime);

  assert.equal(exitCode, 0);
  assert.equal(runtime.config.defaultFormat, 'jsonl');
  assert.equal(runtime.readStdout(), 'Format par défaut défini sur jsonl.\n');

  const beforeStatus = runtime.readStdout().length;
  const statusExitCode = await runCli(['status', '--json'], runtime);

  assert.equal(statusExitCode, 0);
  assert.match(runtime.readStdout().slice(beforeStatus), new RegExp(`"cliVersion": "${packageJson.version}"`));
  assert.match(runtime.readStdout().slice(beforeStatus), /"defaultFormat": "jsonl"/);
});

test('whoiam falls back to the local session when the backend route is unavailable', async () => {
  const runtime = createRuntime({
    fetchImpl: async (url, init) => {
      if (url.endsWith('/api/auth/whoiam')) {
        assert.equal(init.headers.Authorization, 'Bearer access-token');
        return createResponse(400, {
          status: 'KO',
          error: {
            message: 'Action "whoiam" does not exist and was not trapped in __call()',
          },
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'admin@pandopia.com',
    organismeRef: 'francehabitation',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });

  const exitCode = await runCli(['whoiam'], runtime);

  assert.equal(exitCode, 0);
  assert.match(runtime.readStdout(), /Connecté : oui/);
  assert.match(runtime.readStdout(), /Email : admin@pandopia\.com/);
  assert.match(runtime.readStdout(), /Organisation : francehabitation/);
  assert.match(runtime.readStdout(), /Identifiant de clé API : client-id/);
  assert.equal(runtime.readStderr(), '');
});

test('history maps to the catalog history endpoint and supports json output', async () => {
  {
    const runtime = createRuntime({
      fetchImpl: async (url) => {
        if (url.endsWith('/api/catalog/diag_dpereglementaire/1235/DIAG_STATUS')) {
          return createResponse(200, {
            status: 'ok',
            data: [
              {
                changedAtTimestamp: 1710835200,
                changedAt: '2024-03-19T10:00:00+01:00',
                mode: 'm',
                modeName: 'manuel',
                value: 'valide',
                userId: 42,
                clientId: 23,
              },
            ],
          });
        }

        throw new Error(`Unexpected URL ${url}`);
      },
    });

    await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
      email: 'admin@pandopia.com',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      clientSecret: 'client-secret',
    });

    const exitCode = await runCli(
      ['history', 'diag_dpereglementaire', '1235', 'DIAG_STATUS'],
      runtime
    );

    assert.equal(exitCode, 0);
    assert.match(runtime.readStdout(), /2024-03-19T10:00:00\+01:00/);
    assert.match(runtime.readStdout(), /manuel/);
    assert.match(runtime.readStdout(), /valide/);
  }

  {
    const runtime = createRuntime({
      fetchImpl: async (url) => {
        if (url.endsWith('/api/catalog/diag_dpereglementaire/1235/DIAG_STATUS')) {
          return createResponse(200, {
            status: 'ok',
            data: [
              {
                changedAtTimestamp: 1710835200,
                changedAt: '2024-03-19T10:00:00+01:00',
                mode: 'm',
                modeName: 'manuel',
                value: 'valide',
              },
            ],
          });
        }

        throw new Error(`Unexpected URL ${url}`);
      },
    });

    await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
      email: 'admin@pandopia.com',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      clientSecret: 'client-secret',
    });

    const exitCode = await runCli(
      ['history', 'diag_dpereglementaire', '1235', 'DIAG_STATUS', '--json'],
      runtime
    );

    assert.equal(exitCode, 0);
    assert.match(runtime.readStdout(), /"status": "ok"/);
    assert.match(runtime.readStdout(), /"modeName": "manuel"/);
  }
});

test('list supports jsonl output and explicit format flags override the configured default', async () => {
  const runtime = createRuntime({
    fetchImpl: async (url) => {
      if (url.endsWith('/api/catalog/diag_dpereglementaire')) {
        return createResponse(200, {
          status: 'ok',
          pagination: { page: 1, perPage: 10, nbPages: 1, totalNb: 1 },
          data: [{ id: 1235, DIAG_STATUS: 'valide' }],
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'admin@pandopia.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });
  await runtime.sessionStore.setDefaultFormat('json');

  const jsonlExitCode = await runCli(
    ['list', '--jsonl', 'diag_dpereglementaire'],
    runtime
  );

  assert.equal(jsonlExitCode, 0);
  assert.equal(runtime.readStdout(), '{"id":1235,"DIAG_STATUS":"valide"}\n');

  const markdownRuntime = createRuntime({
    fetchImpl: async (url) => {
      if (url.endsWith('/api/catalog/diag_dpereglementaire')) {
        return createResponse(200, {
          status: 'ok',
          pagination: { page: 1, perPage: 10, nbPages: 1, totalNb: 1 },
          data: [{ id: 1235, DIAG_STATUS: 'valide' }],
        });
      }

      throw new Error(`Unexpected URL ${url}`);
    },
  });

  await markdownRuntime.sessionStore.saveLogin(DEFAULT_SERVER, {
    email: 'admin@pandopia.com',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
  });
  await markdownRuntime.sessionStore.setDefaultFormat('jsonl');

  const markdownExitCode = await runCli(
    ['list', '--md', 'diag_dpereglementaire'],
    markdownRuntime
  );

  assert.equal(markdownExitCode, 0);
  assert.match(markdownRuntime.readStdout(), /Page 1 \/ 1 \| par page 10 \| total 1/);
  assert.match(markdownRuntime.readStdout(), /\| id \| DIAG_STATUS \|/);
});

const ticketArgs = ['create', 'ticket', '--TICKET_PROJECT=SIP', '--TICKET_CONTENT', 'Filtrer A=B & C'];

async function createObjectRuntime({ prompt, fetchImpl } = {}) {
  const runtime = createRuntime({
    prompt,
    fetchImpl: async (url, init, index) => {
      if (init.method === 'GET') {
        const params = [
          { code: 'TICKET_PROJECT', name: 'Projet', type: 'string', create: 'required', update: true },
          { code: 'TICKET_CONTENT', name: 'Contenu', type: 'textarea', create: 'required', update: true },
          { code: 'TICKET_URGENT', type: 'bool', create: 'optional', update: true },
          ...['TICKET_TITLE', 'TICKET_ASSIGNEE', 'TICKET_SUBTYPE', 'TICKET_DUEDATE']
            .map((code) => ({ code, type: 'string', create: 'optional', update: true })),
          { code: 'TICKET_STATUS', type: 'list', update: true },
          { code: 'TICKET_AUTHOR', type: 'list' },
        ];
        if (url.endsWith('/parameter/params')) {
          return createResponse(200, { data: { filters: [], params: [
            ...['code', 'inOut', 'group', 'name', 'type'].map(code => ({ code, type: 'string', create: 'required' })),
            { code: 'masquage', type: 'string', allowEmpty: true, update: true },
          ] } });
        }
        if (url.endsWith('/exemple/params')) {
          return createResponse(200, { data: { filters: [], params: [
            { code: 'NOM', type: 'string', create: 'required' },
            { code: 'ACTIF', type: 'bool', create: 'optional', update: true },
          ] } });
        }
        return createResponse(200, {
          status: 'ok', data: { filters: [], params: url.endsWith('/ticket/params') ? params : [] },
        });
      }
      if (fetchImpl) return fetchImpl(url, init, index);
      if (init.method === 'PUT') {
        return createResponse(200, { status: 'ok', data: { id: 12345, ...JSON.parse(init.body) } });
      }
      return createResponse(201, { status: 'ok', data: { id: 1235, ...JSON.parse(init.body) } });
    },
  });
  await runtime.sessionStore.saveLogin('test', {
    email: 'admin@example.invalid', accessToken: 'access-token',
    refreshToken: 'refresh-token', clientId: 'client-id', clientSecret: 'client-secret',
  });
  return runtime;
}

test('create ticket envoie les champs en JSON au serveur actif et affiche le ticket créé', async () => {
  const runtime = await createObjectRuntime();
  const args = [
    ...ticketArgs, '--TICKET_TITLE=Tri', '--TICKET_ASSIGNEE=admin@pandopia.com',
    '--TICKET_URGENT', '--TICKET_SUBTYPE=feature', '--TICKET_DUEDATE=2027-01-31', '--json',
  ];
  assert.equal(await runCli(args, runtime), 0);
  assert.equal(runtime.calls.length, 2);
  const [discovery, { url, init }] = runtime.calls;
  assert.equal(discovery.url, 'https://test.pandopia.com/api/catalog/ticket/params');
  assert.equal(discovery.init.method, 'GET');
  assert.equal(url, 'https://test.pandopia.com/api/catalog/ticket');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer access-token');
  assert.equal(init.headers['Content-Type'], 'application/json');
  const fields = JSON.parse(init.body);
  assert.deepEqual(fields, {
    TICKET_PROJECT: 'SIP', TICKET_CONTENT: 'Filtrer A=B & C', TICKET_TITLE: 'Tri',
    TICKET_ASSIGNEE: 'admin@pandopia.com', TICKET_URGENT: true,
    TICKET_SUBTYPE: 'feature', TICKET_DUEDATE: '2027-01-31',
  });
  assert.deepEqual(JSON.parse(runtime.readStdout()), { status: 'ok', data: { id: 1235, ...fields } });
});

test('create guide la saisie des champs obligatoires déclarés dans le catalogue', async () => {
  const runtime = await createObjectRuntime({
    prompt: new MockPrompt({ answers: ['SIP', 'Trier les lignes'] }),
  });
  runtime.interactive = true;
  assert.equal(await runCli(['create', 'ticket', '--jsonl'], runtime), 0);
  const expected = { TICKET_PROJECT: 'SIP', TICKET_CONTENT: 'Trier les lignes' };
  assert.deepEqual(JSON.parse(runtime.calls[1].init.body), expected);
  assert.deepEqual(JSON.parse(runtime.readStdout()), { id: 1235, ...expected });
});

test('create suit la déclaration d’un nouveau type fictif sans option propre à ce modèle', async () => {
  const runtime = await createObjectRuntime();
  assert.equal(await runCli(['create', 'exemple', '--NOM=Essai', '--ACTIF'], runtime), 0);
  const { url, init } = runtime.calls[1];
  assert.equal(url, 'https://test.pandopia.com/api/catalog/exemple');
  assert.deepEqual(JSON.parse(init.body), { NOM: 'Essai', ACTIF: true });
});

test('create affiche l’aide sans écriture et demande la connexion avant la saisie', async () => {
  const runtime = createRuntime();
  runtime.interactive = true;
  assert.equal(await runCli(['create', 'ticket', '--help'], runtime), 0);
  assert.match(runtime.readStdout(), /pandopia create <catalogType>/);
  assert.equal(await runCli(['create', 'ticket'], runtime), 1);
  assert.match(runtime.readStderr(), /pandopia login/);
  assert.equal(runtime.calls.length, 0);
});

test('create refuse les types, options et arguments invalides avant tout POST', async () => {
  for (const args of [
    ['create'], ['create', 'organisme'], ['create', 'ticket'], ['create', 'ticket/1'],
    ['create', 'ticket', '--TICKET_PROJECT=SIP'], [...ticketArgs, 'inattendu'],
    ['create', 'ticket', '--TICKET_PROJECT', '--TICKET_CONTENT=test'],
    [...ticketArgs, '--page=1'], [...ticketArgs, '--json', '--md'],
    [...ticketArgs, '--TICKET_STATUS=todo'], [...ticketArgs, '--TICKET_TYPE=comment'],
    [...ticketArgs, '--TICKET_AUTHOR=autre@example.invalid'], [...ticketArgs, '--organismeRef=test'],
    [...ticketArgs, '--TICKET_CONTENT=autre'], [...ticketArgs, '--TICKET_URGENT=peut-être'],
  ]) {
    const runtime = await createObjectRuntime();
    assert.equal(await runCli(args, runtime), 1, args.join(' '));
    assert.ok(runtime.calls.every(({ init }) => init.method === 'GET'));
    assert.ok(runtime.readStderr());
  }
});

test('create renouvelle le jeton après un refus 401 en conservant la méthode et les champs', async () => {
  const runtime = await createObjectRuntime({
    fetchImpl: async (url, init, index) => {
      if (index === 1) return createResponse(401, { status: 'ko' });
      if (index === 2) return createResponse(200, { access_token: 'renouvelé' });
      return createResponse(201, { status: 'ok', data: { id: 1235 } });
    },
  });
  assert.equal(await runCli([...ticketArgs, '--TICKET_URGENT=false', '--md'], runtime), 0);
  const [, first, refresh, last] = runtime.calls;
  assert.equal(runtime.calls.length, 4);
  assert.match(refresh.url, /\/api\/auth\/refreshtoken$/);
  assert.equal(last.url, first.url);
  assert.equal(last.init.method, 'POST');
  assert.equal(last.init.headers.Authorization, 'Bearer renouvelé');
  assert.equal(last.init.body, first.init.body);
  assert.equal(JSON.parse(last.init.body).TICKET_URGENT, false);
  assert.match(runtime.readStdout(), /\| id \| 1235 \|/);
});

test('create signale un refus ou une réponse inattendue sans rejouer la création', async () => {
  for (const [status, message] of [
    [403, 'Administrateur requis'], [400, 'Invalid controller specified (catalog)'],
    [200, 'Création non confirmée'],
  ]) {
    const runtime = await createObjectRuntime({
      fetchImpl: async () => createResponse(status, { status: 'ko', error: { message } }),
    });
    assert.equal(await runCli(ticketArgs, runtime), 1);
    assert.equal(runtime.calls.length, 2);
    assert.ok(runtime.readStderr().includes(message));
    assert.equal(runtime.readStdout(), '');
  }
});

test('create accepte également la notation CHAMP=valeur', async () => {
  const runtime = await createObjectRuntime();
  assert.equal(await runCli(['create', 'ticket', 'TICKET_PROJECT=SIP', 'TICKET_CONTENT=Filtrer A=B & C'], runtime), 0);
  assert.equal(runtime.calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(runtime.calls[1].init.body), { TICKET_PROJECT: 'SIP', TICKET_CONTENT: 'Filtrer A=B & C' });
});

const updateArgs = ['update', 'ticket', '12345'];
test('update transmet uniquement les champs demandés et affiche le ticket renvoyé par le serveur', async () => {
  const ticket = { id: 12345, TICKET_TITLE: 'roger', TICKET_STATUS: 'todo', TICKET_PROJECT: 'SIP' };
  const runtime = await createObjectRuntime({
    fetchImpl: async () => createResponse(200, { status: 'ok', data: ticket }),
  });
  runtime.interactive = true;
  assert.equal(await runCli([...updateArgs, 'TICKET_TITLE=roger', 'TICKET_STATUS=à faire', '--json'], runtime), 0);
  assert.equal(runtime.calls.length, 2);
  const [discovery, { url, init }] = runtime.calls;
  assert.equal(discovery.url, 'https://test.pandopia.com/api/catalog/ticket/params');
  assert.equal(discovery.init.method, 'GET');
  assert.equal(url, 'https://test.pandopia.com/api/catalog/ticket/12345');
  assert.equal(init.method, 'PUT');
  assert.equal(init.headers.Authorization, 'Bearer access-token');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(init.body), { TICKET_TITLE: 'roger', TICKET_STATUS: 'à faire' });
  assert.deepEqual(JSON.parse(runtime.readStdout()), { status: 'ok', data: ticket });
});

test('update préserve les espaces, accents, guillemets et signes égal avec les trois syntaxes', async () => {
  const title = 'Export A=B  pour le projet "été"';
  for (const fields of [
    [`TICKET_TITLE=${title}`, 'TICKET_STATUS=todo', 'TICKET_URGENT=0'],
    [`--TICKET_TITLE=${title}`, '--TICKET_STATUS=todo', '--TICKET_URGENT=false'],
    ['--TICKET_TITLE', title, '--TICKET_STATUS', 'todo', '--TICKET_URGENT', '0'],
  ]) {
    const runtime = await createObjectRuntime();
    assert.equal(await runCli([...updateArgs, ...fields, '--jsonl'], runtime), 0);
    const expected = { TICKET_TITLE: title, TICKET_STATUS: 'todo', TICKET_URGENT: false };
    assert.deepEqual(JSON.parse(runtime.calls[1].init.body), expected);
    assert.deepEqual(JSON.parse(runtime.readStdout()), { id: 12345, ...expected });
  }
});

test('update suit les champs du modèle annoncé et distingue les droits de création et de modification', async () => {
  const runtime = await createObjectRuntime();
  assert.equal(await runCli(['update', 'exemple', '12345', '--ACTIF'], runtime), 0);
  assert.equal(runtime.calls[1].url, 'https://test.pandopia.com/api/catalog/exemple/12345');
  assert.deepEqual(JSON.parse(runtime.calls[1].init.body), { ACTIF: true });
  assert.match(runtime.readStdout(), /\| ACTIF \| true \|/);
  assert.equal(await runCli(['params', 'exemple', '--md'], runtime), 0);
  assert.match(runtime.readStdout(), /\| create \| update \|/);
});

test('update affiche l’aide sans connexion ni écriture', async () => {
  const runtime = createRuntime();
  assert.equal(await runCli(['update', '--help'], runtime), 0);
  assert.match(runtime.readStdout(), /TICKET_STATUS="à faire"/);
  assert.equal(runtime.calls.length, 0);
});

test('update refuse les arguments incorrects, les doublons et les champs interdits sans envoyer de modification', async () => {
  for (const args of [
    ['update'], ['update', 'ticket'], updateArgs, [...updateArgs, '--json'],
    ...['0', '-1', '1e2', '01', '1/2', '1234567890123456789', 'TICKET_TITLE=x']
      .map((id) => ['update', 'ticket', id, 'TICKET_TITLE=roger']),
    ['update', 'ticket/1', '2', 'TICKET_TITLE=A'], ['update', 'organisme', '1', 'NOM=A'],
    ['update', 'exemple', '1', 'NOM=A'], [...updateArgs, 'TICKET_TITLE'], [...updateArgs, '=a'],
    [...updateArgs, 'TICKET_STATUS=à', 'faire'], [...updateArgs, 'TICKET_TITLE=  '],
    [...updateArgs, 'TICKET_TITLE=x', '--TICKET_TITLE=y'], [...updateArgs, 'TICKET_TITLE=x', 'TICKET_TITLE=y'],
    [...updateArgs, '--TICKET_STATUS'], [...updateArgs, 'TICKET_URGENT=non'], [...updateArgs, 'TICKET_AUTHOR=test'],
    [...updateArgs, 'TICKET_TITLE=x', '--page=1'], [...updateArgs, '__proto__=x'], [...updateArgs, '--constructor=x'],
  ]) {
    const runtime = await createObjectRuntime();
    assert.equal(await runCli(args, runtime), 1, args.join(' '));
    assert.ok(runtime.calls.every(({ init }) => init.method === 'GET'));
    assert.ok(runtime.readStderr());
  }
});

test('update conserve la méthode et les champs au renouvellement du jeton', async () => {
  const runtime = await createObjectRuntime({
    fetchImpl: async (url, init, index) => {
      if (index === 1) return createResponse(401, { status: 'ko' });
      if (index === 2) return createResponse(200, { access_token: 'renouvelé' });
      return createResponse(200, { status: 'ok', data: { id: '12345' } });
    },
  });
  assert.equal(await runCli([...updateArgs, 'TICKET_STATUS=à faire'], runtime), 0);
  const [, first, refresh, last] = runtime.calls;
  assert.match(refresh.url, /\/api\/auth\/refreshtoken$/);
  assert.equal(last.url, first.url);
  assert.equal(last.init.method, 'PUT');
  assert.equal(last.init.headers.Authorization, 'Bearer renouvelé');
  assert.equal(last.init.body, first.init.body);
});

test('update signale un refus ou un autre identifiant sans rejouer la modification', async () => {
  for (const [status, payload, message] of [
    [403, { status: 'ko', error: { message: 'Administrateur requis' } }, 'Administrateur requis'],
    [200, { status: 'ok', data: { id: 12346 } }, 'Modification non confirmée'],
  ]) {
    const runtime = await createObjectRuntime({ fetchImpl: async () => createResponse(status, payload) });
    assert.equal(await runCli([...updateArgs, 'TICKET_TITLE=roger'], runtime), 1);
    assert.equal(runtime.calls.length, 2);
    assert.ok(runtime.readStderr().includes(message));
    assert.equal(runtime.readStdout(), '');
  }
});

test('params and get support markdown and json output', async () => {
  {
    const runtime = createRuntime({
      fetchImpl: async (url) => {
        if (url.endsWith('/api/catalog/diag_dpereglementaire/params')) {
          return createResponse(200, {
            status: 'ok',
            data: {
              filters: ['DIAG_STATUS', 'organismeRef'],
              params: [
                { code: 'DIAG_STATUS', name: 'Statut', type: 'list', required: false },
              ],
            },
          });
        }
        throw new Error(`Unexpected URL ${url}`);
      },
    });

    await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
      email: 'cyril.bele@gmail.com',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      clientSecret: 'client-secret',
    });

    const exitCode = await runCli(['params', 'diag_dpereglementaire'], runtime);
    assert.equal(exitCode, 0);
    assert.match(runtime.readStdout(), /## Filtres/);
    assert.match(runtime.readStdout(), /DIAG_STATUS/);
    assert.match(runtime.readStdout(), /Statut/);
  }

  {
    const runtime = createRuntime({
      fetchImpl: async (url) => {
        if (url.endsWith('/api/catalog/diag_dpereglementaire/1235?paramsList=DIAG_STATUS')) {
          return createResponse(200, {
            status: 'ok',
            data: { id: 1235, DIAG_STATUS: 'valide' },
          });
        }
        throw new Error(`Unexpected URL ${url}`);
      },
    });

    await runtime.sessionStore.saveLogin(DEFAULT_SERVER, {
      email: 'cyril.bele@gmail.com',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      clientSecret: 'client-secret',
    });

    const exitCode = await runCli(
      ['get', 'diag_dpereglementaire', '1235', '--params', 'DIAG_STATUS', '--json'],
      runtime
    );
    assert.equal(exitCode, 0);
    assert.match(runtime.readStdout(), /"status": "ok"/);
    assert.match(runtime.readStdout(), /"DIAG_STATUS": "valide"/);
  }
});

test('les paramètres suivent les champs du catalogue et permettent de retirer un masque', async () => {
  const runtime = await createObjectRuntime();
  const fields = { code: 'DEMO_LABEL', inOut: 'demo', group: 'infos', name: 'Mon libellé', type: 'string' };
  const args = Object.entries(fields).map(([code, value]) => code + '=' + value);
  assert.equal(await runCli(['create', 'parameter', ...args], runtime), 0);
  assert.deepEqual(JSON.parse(runtime.calls[1].init.body), fields);
  assert.equal(await runCli(['update', 'parameter', '12345', 'masquage='], runtime), 0);
  assert.deepEqual(JSON.parse(runtime.calls[3].init.body), { masquage: '' });
});

test('la création et la modification en colonne exigent le SQL puis le CSV avant tout appel', async () => {
  for (const args of [['create', 'parameter', '--isDBColumn'], ['update', 'parameter', '42', 'isDBColumn=true']]) {
    const runtime = await createObjectRuntime();
    assert.equal(await runCli(args, runtime), 1);
    assert.match(runtime.readStderr(), /SQL puis un import CSV/);
    assert.equal(runtime.calls.length, 0);
  }
});
