import type {
  CatalogParamDefinition,
  CatalogParamHistoryEntry,
  CatalogTypeParamsData,
  CatalogType,
  Pagination,
  WhoIAmSummary,
  WriterLike,
} from './types';
import type { SessionStatus } from './session';

function escapeMarkdownCell(value: unknown): string {
  return stringifyCell(value).replace(/\|/g, '\\|').replace(/\n/g, '<br />');
}

function stringifyCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (Array.isArray(value)) {
    return value.map((item) => stringifyCell(item)).join(', ');
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

function collectColumns(rows: Array<Record<string, unknown>>): string[] {
  const columns: string[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }

  return columns;
}

export function renderMarkdownTable(
  rows: Array<Record<string, unknown>>,
  columns: string[]
): string {
  if (rows.length === 0) {
    return 'Aucun résultat.';
  }

  const header = `| ${columns.join(' | ')} |`;
  const separator = `| ${columns.map(() => '---').join(' | ')} |`;
  const body = rows.map(
    (row) =>
      `| ${columns.map((column) => escapeMarkdownCell(row[column])).join(' | ')} |`
  );

  return [header, separator, ...body].join('\n');
}

export function renderTable(
  rows: Array<Record<string, unknown>>,
  columns: string[]
): string {
  return renderMarkdownTable(rows, columns);
}

function renderStatus(status: SessionStatus): string {
  if (status.loggedIn) {
    const label = status.userName || status.email || 'utilisateur authentifié';
    return `connecté en tant que ${label}`;
  }
  return 'non connecté';
}

export function renderRootHelp(status: SessionStatus): string {
  return [
    'CLI catalogue Pandopia',
    '',
    `Serveur actif : ${status.server}`,
    `Statut de connexion : ${renderStatus(status)}`,
    `Format par défaut : ${status.defaultFormat}`,
    '',
    'Usage :',
    '  pandopia <command> [options]',
    '',
    'Commandes :',
    '  pandopia setServer <serveur>                Définit le serveur actif',
    '  pandopia setFormat <format>                Définit le format de sortie par défaut',
    '  pandopia login [email]                      Authentifie et stocke les identifiants',
    '  pandopia logout                             Supprime les identifiants du serveur actif',
    '  pandopia whoiam                             Affiche l’utilisateur authentifié et la clé API',
    '  pandopia status                             Alias de whoiam',
    '  pandopia types [--json|--jsonl|--md]        Liste les types de catalogue exposés',
    '  pandopia params <catalogType> [flags]       Affiche les filtres et paramètres d’un type',
    '  pandopia list <catalogType> [flags]         Liste les objets du catalogue',
    '  pandopia find <catalogType> <text> [flags]  Alias de list --search',
    '  pandopia search <text> [--type TYPE] [--searchMode=souple]  Recherche globale dans Meilisearch',
    '  pandopia get <catalogType> <objectId> [flags]  Récupère un objet du catalogue',
    '  pandopia create <catalogType> [flags]       Crée un objet du catalogue (administrateur avec droit d’écriture)',
    '  pandopia update <catalogType> <id> CHAMP=valeur ...  Modifie les champs indiqués',
    '  pandopia history <catalogType> <objectId> <paramCode> [flags]  Affiche un historique',
    '  pandopia logs [flags]                       Recherche dans les logs de production',
    '',
    'Exemples :',
    '  pandopia --version',
    '  pandopia setServer test',
    '  pandopia setFormat jsonl',
    '  pandopia login cyril.bele@gmail.com',
    '  pandopia status',
    '  pandopia types',
    '  pandopia params diag_dpereglementaire',
    '  pandopia list diag_dpereglementaire --DIAG_STATUS=valide --organismeRef=lmh_6',
    '  pandopia list git --GIT_TICKETID=20185',
    '  pandopia find diag_dpereglementaire "lmh"',
    '  pandopia search "diagnostics validés"',
    '  pandopia search CDS-745 --type=diag',
    '  pandopia search "diagnostic approché" --searchMode=souple',
    '  pandopia get diag_dpereglementaire 1235',
    '  pandopia create ticket --TICKET_PROJECT=SIP --TICKET_CONTENT="Corriger le filtre des dossiers"',
    '  pandopia update ticket 12345 TICKET_TITLE=roger TICKET_STATUS="à faire"',
    '  pandopia history diag_dpereglementaire 1235 DIAG_STATUS',
    '  pandopia logs --date 2026-04-29 --log-level ERR --search "SQL"',
  ].join('\n');
}

export function renderCommandUsage(
  command:
    | 'list'
    | 'find'
    | 'search'
    | 'get'
    | 'create'
    | 'update'
    | 'params'
    | 'history'
    | 'logs'
    | 'setServer'
    | 'setFormat'
): string {
  if (command === 'setServer') {
    return [
      'Usage :',
      '  pandopia setServer <serveur>',
      '',
      'Exemples :',
      '  pandopia setServer test',
      '  pandopia setServer local',
      '  pandopia setServer https://app.pandopia.com/api/catalog',
      '',
      'Valeurs acceptées :',
      '  app, test, local, une origine brute, ou une URL complète en /api/catalog.',
    ].join('\n');
  }

  if (command === 'setFormat') {
    return [
      'Usage :',
      '  pandopia setFormat <json|jsonl|md>',
      '',
      'Exemples :',
      '  pandopia setFormat md',
      '  pandopia setFormat json',
      '  pandopia setFormat jsonl',
    ].join('\n');
  }

  if (command === 'list') {
    return [
      'Usage :',
      '  pandopia list <catalogType> [--page N] [--per-page N] [--search TEXT] [--params A,B] [--json|--jsonl|--md] [filters...]',
      '',
      'Exemples :',
      '  pandopia list diag_dpereglementaire --DIAG_STATUS=valide --organismeRef=lmh_6',
      '  pandopia list git --GIT_TICKETID=20185',
      '',
      'Astuce :',
      '  Utilisez pandopia types pour découvrir les types de catalogue disponibles.',
    ].join('\n');
  }

  if (command === 'find') {
    return [
      'Usage :',
      '  pandopia find <catalogType> <text> [--page N] [--per-page N] [--params A,B] [--json|--jsonl|--md] [filters...]',
      '',
      'Exemple :',
      '  pandopia find diag_dpereglementaire "lmh"',
      '',
      'Astuce :',
      '  Utilisez pandopia types pour découvrir les types de catalogue disponibles.',
    ].join('\n');
  }

  if (command === 'search') {
    return [
      'Usage :',
      '  pandopia search <text> [--type TYPE] [--searchMode=souple] [--page N] [--per-page N] [--json|--jsonl|--md]',
      '  Tous les termes sont exigés par défaut. Utilisez --searchMode=souple pour une recherche approximative.',
      '',
      'Types disponibles :',
      '  ticket, mailstore, ficheCEE, expertDoc, site, diag',
      '',
      'Exemples :',
      '  pandopia search CDS-745',
      '  pandopia search CDS-745 --type=diag',
      '  pandopia search "diagnostics validés"',
      '  pandopia search "diagnostic approché" --searchMode=souple',
    ].join('\n');
  }

  if (command === 'get') {
    return [
      'Usage :',
      '  pandopia get <catalogType> <objectId> [--params A,B] [--json|--jsonl|--md]',
      '',
      'Exemple :',
      '  pandopia get diag_dpereglementaire 1235',
      '',
      'Astuce :',
      '  Utilisez pandopia types pour découvrir les types de catalogue disponibles.',
    ].join('\n');
  }

  if (command === 'create') {
    return [
      'Usage :',
      '  pandopia create <catalogType> [options] [--json|--jsonl|--md]',
      '  pandopia create ticket --TICKET_PROJECT <projet> --TICKET_CONTENT <contenu>',
      '',
      'Le serveur indique les champs disponibles dans pandopia params <catalogType>.',
      'Dans un terminal, la commande demande les champs obligatoires manquants.',
      'Comptes ADMIN habilités et compte IA autorisé pour ticket, parameter, mapparamsgroup, mapfile et mapfiletype.',
      '  pandopia create parameter code=DEMO_LABEL inOut=demo group=infos name=Libellé type=string',
      'Pour un paramètre en colonne, appliquez le SQL avant d’importer le CSV.',
      '',
      'Options du ticket',
      '  --TICKET_TITLE <titre>',
      '  --TICKET_ASSIGNEE <email>',
      '  --TICKET_SUBTYPE <bugfix|feature>',
      '  --TICKET_URGENT[=true|false]',
      '  --TICKET_DUEDATE <AAAA-MM-JJ ou JJ/MM/AAAA>',
    ].join('\n');
  }

  if (command === 'update') {
    return [
      '  pandopia update <catalogType> <id> CHAMP=valeur [CHAMP=valeur ...] [--json|--jsonl|--md]',
      '',
      '  pandopia update ticket 12345 TICKET_TITLE=roger TICKET_STATUS="à faire"',
      '  pandopia update ticket 12345 --TICKET_TITLE "Export SIP" --TICKET_STATUS=todo',
      '',
      'Entourez les valeurs contenant des espaces de guillemets. Le premier = sépare le champ de sa valeur.',
      'Les listes acceptent un code ou un libellé exact. La commande affiche l’objet après modification.',
      'Consultez la colonne update de pandopia params <catalogType> pour connaître les champs modifiables.',
      'Comptes ADMIN habilités et compte IA autorisé pour ticket, parameter, mapparamsgroup, mapfile et mapfiletype.',
      '  pandopia update parameter 12345 name="Nouveau libellé"',
      'Le stockage en colonne ne se modifie pas par le catalogue.',
    ].join('\n');
  }

  if (command === 'history') {
    return [
      'Usage :',
      '  pandopia history <catalogType> <objectId> <paramCode> [--json|--jsonl|--md]',
      '',
      'Exemple :',
      '  pandopia history diag_dpereglementaire 1235 DIAG_STATUS',
      '',
      'Astuce :',
      '  Utilisez pandopia params <catalogType> pour découvrir les paramètres disponibles.',
    ].join('\n');
  }

  if (command === 'logs') {
    return [
      '# Logs production',
      '',
      'Usage :',
      '  pandopia logs [--date YYYY-MM-DD] [--page N] [--per-page N] [--search TEXT] [--session-id ID] [--log-level LEVEL] [--file-type TYPE] [--environment ENV] [--message TEXT] [--log-code N] [--json|--jsonl|--md]',
      '',
      'Règle de sécurité :',
      '  Ajoutez au moins un filtre précis parmi --search, --message, --session-id ou --log-code.',
      '  Les filtres --date, --file-type, --log-level et --environment seuls sont refusés pour éviter de saturer la lecture des logs.',
      '',
      'Paramètres :',
      '  --date YYYY-MM-DD ou DD/MM/YYYY   Date des logs, défaut aujourd\'hui',
      '  --search TEXT                     Recherche dans message, environnement, session ou niveau, minimum 3 caractères',
      '  --message TEXT                    Recherche limitée au message, minimum 3 caractères',
      '  --session-id ID                   Filtre exact sur le Session ID, minimum 4 caractères',
      '  --log-code N                      Filtre exact sur le code numérique du log, valeur positive',
      '  --log-level LEVEL                 Niveau parmi INFO, NOTICE, WARN, ERR, CRIT, EMERG, ALERT',
      '  --file-type TYPE                  Type parmi prod, backup, backup2, backup3',
      '  --environment ENV                 Environnement exact',
      '  --page N                          Page de résultats, défaut 1, max 20',
      '  --per-page N                      Nombre de résultats par page, défaut 20, max 50',
      '',
      'Exemples :',
      '  pandopia logs --search "SQLSTATE"',
      '  pandopia logs --session-id abcdef12',
      '  pandopia logs --log-code 3',
      '  pandopia logs --date 2026-04-29 --log-level ERR --search "SQL"',
    ].join('\n');
  }

  return [
    'Usage :',
    '  pandopia params <catalogType> [--json|--jsonl|--md]',
    '',
    'Exemple :',
    '  pandopia params diag_dpereglementaire',
    '',
    'Astuce :',
    '  Utilisez pandopia types pour découvrir les types de catalogue disponibles.',
  ].join('\n');
}

export function renderTypes(types: CatalogType[]): string {
  return renderMarkdownTable(
    types.map((item) => ({
      type: item.type,
      objectName: item.objectName,
    })),
    ['type', 'objectName']
  );
}

function getParamColumns(params: CatalogParamDefinition[]): string[] {
  const preferred = [
    'code',
    'name',
    'type',
    'create',
    'update',
    'allowEmpty',
    'required',
    'description',
    'default',
    'values',
  ];
  return preferred.filter((column) =>
    params.some((param) => param[column] !== undefined)
  );
}

export function renderParams(data: CatalogTypeParamsData): string {
  const filters = data.filters.length
    ? data.filters.map((filter) => `- \`${filter}\``).join('\n')
    : 'Aucun filtre.';
  const columns = getParamColumns(data.params);
  const params =
    data.params.length === 0
      ? 'Aucun paramètre.'
      : renderMarkdownTable(
          data.params.map((param) => {
            const row: Record<string, unknown> = {};
            for (const column of columns) {
              row[column] = param[column];
            }
            return row;
          }),
          columns
        );

  return ['## Filtres', '', filters, '', '## Paramètres', '', params].join('\n');
}

export function renderPagination(pagination: Pagination): string {
  return `Page ${pagination.page} / ${pagination.nbPages} | par page ${pagination.perPage} | total ${pagination.totalNb}`;
}

export function renderRecord(record: Record<string, unknown>): string {
  const entries = Object.entries(record).map(([field, value]) => ({
    champ: field,
    valeur: value,
  }));

  return renderMarkdownTable(entries, ['champ', 'valeur']);
}

export function renderRecords(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) {
    return 'Aucun résultat.';
  }

  return renderMarkdownTable(rows, collectColumns(rows));
}

export function renderHistory(entries: CatalogParamHistoryEntry[]): string {
  if (entries.length === 0) {
    return 'Aucun historique.';
  }

  return renderMarkdownTable(
    entries.map((entry) => ({
      changedAt: entry.changedAt,
      mode: entry.mode,
      modeName: entry.modeName,
      value: entry.value,
      userId: entry.userId,
      clientId: entry.clientId,
      workId: entry.workId,
      projectId: entry.projectId,
      ticketId: entry.ticketId,
    })),
    ['changedAt', 'mode', 'modeName', 'value', 'userId', 'clientId', 'workId', 'projectId', 'ticketId']
  );
}

export function renderWhoIAm(summary: WhoIAmSummary): string {
  return [
    '## Statut',
    '',
    `- Connecté : ${summary.connected ? 'oui' : 'non'}`,
    `- Serveur : ${summary.server}`,
    `- Version CLI : ${summary.cliVersion}`,
    `- Format par défaut : ${summary.defaultFormat}`,
    `- Email : ${summary.email || 'inconnu'}`,
    `- Organisation : ${summary.organismeRef || 'inconnue'}`,
    `- Identifiant de clé API : ${summary.apiKeyId || 'inconnu'}`,
  ].join('\n');
}

export function renderPrettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function renderJsonLines(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((row) => JSON.stringify(row)).join('\n');
  }

  if (value === undefined) {
    return '';
  }

  return JSON.stringify(value);
}

export function writeLine(writer: WriterLike, message = ''): void {
  writer.write(`${message}\n`);
}
