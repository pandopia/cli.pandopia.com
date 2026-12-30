# Pandopia CLI

Une CLI pour l'API catalogue de Pandopia, compatible macOS, Linux et Windows.

## Installation

### Développement local

```bash
bun install
bun run build
npm install -g .
```

### Utilisation

```bash
pandopia
pandopia --version
pandopia setServer test
pandopia setFormat md
pandopia login cyril.bele@gmail.com
pandopia status
pandopia types
pandopia params diag_dpereglementaire
pandopia list diag_dpereglementaire --DIAG_STATUS=valide --organismeRef=lmh_6
pandopia list git --GIT_TICKETID=20185
pandopia find diag_dpereglementaire "lmh"
pandopia search CDS-745
pandopia search CDS-745 --type=diag
pandopia search "diagnostics validés"
pandopia search "diagnostic approché" --searchMode=souple
pandopia get diag_dpereglementaire 1235
pandopia history diag_dpereglementaire 1235 DIAG_STATUS
pandopia logs --date 2026-04-29 --log-level ERR --search "SQL"
```

## Sélection du serveur

Par défaut, la CLI cible `https://app.pandopia.com`.

Vous pouvez changer le serveur actif:

```bash
pandopia setServer test
pandopia setServer local
pandopia setServer https://app.pandopia.com/api/catalog
```

Valeurs de serveur acceptées :

- `app`
- `test`
- `local`
- une origine brute comme `https://app.pandopia.com`
- une URL complète de base catalogue comme `https://app.pandopia.com/api/catalog`

Le serveur actif est enregistré dans `~/.config/pandopia/config.json` et toutes les commandes utilisent ensuite ce serveur.

## Format de sortie

Par défaut, la CLI rend les commandes de lecture au format Markdown (`md`).

Vous pouvez :

- forcer un format ponctuellement avec `--md`, `--json` ou `--jsonl`
- définir le format par défaut avec `pandopia setFormat <md|json|jsonl>`
- vérifier le format courant avec `pandopia status`

Exemples :

```bash
pandopia types --json
pandopia list diag_dpereglementaire --jsonl
pandopia get diag_dpereglementaire 1235 --md
pandopia setFormat jsonl
```

## Authentification

`pandopia login` pour vous identifier avec votre login et mot de passe.

## Commandes

### `pandopia`

Affiche l'aide, le serveur actif et l'état de connexion.

### `pandopia --version`

Affiche la version de la CLI depuis `package.json`.

### `pandopia login [email]`

Demande le mot de passe avec saisie masquée. Si l'email est omis, la CLI le demande aussi.

### `pandopia logout`

Supprime le profil du serveur actif et les secrets associés.

### `pandopia setServer <serveur>`

Définit le serveur actif sans nécessiter de login.

### `pandopia setFormat <format>`

Définit le format de sortie par défaut. Valeurs acceptées : `md`, `json`, `jsonl`.

### `pandopia whoiam`

Indique si la CLI est connectée, le serveur actuellement visé, le format de sortie par défaut, l'email, la référence d'organisation et l'identifiant de clé API.

### `pandopia status`

Alias de `pandopia whoiam`.

### `pandopia types`

Liste les types de catalogue exposés.

### `pandopia params <catalogType>`

Affiche les filtres et paramètres d'un type de catalogue.

### `pandopia list <catalogType> [flags]`

Options réservées :

- `--md`
- `--page`
- `--per-page`
- `--search`
- `--params`
- `--json`
- `--jsonl`

Toute autre option `--key value` ou `--KEY=value` est transmise telle quelle à la query string de l'API.

Exemples :

```bash
pandopia list diag_dpereglementaire --DIAG_STATUS=valide --organismeRef=lmh_6
pandopia list git --GIT_TICKETID=20185
pandopia list diag_dpereglementaire --page 2 --per-page 20 --params DIAG_STATUS,DIAG_DPE_ETIQUETTEDPE
```

### `pandopia find <catalogType> <text> [flags]`

Alias de `pandopia list <catalogType> --search <text>`.

Exemple :

```bash
pandopia find diag_dpereglementaire "lmh"
```

### `pandopia search <text> [flags]`

Recherche globalement dans les objets synchronisés avec Meilisearch. Tous les termes sont exigés
par défaut, comme dans l'application. Chaque résultat contient un champ `type`, réutilisable avec
`--type` pour restreindre la recherche.

Utilisez `--searchMode=souple` pour activer la recherche approximative.

Options : `--type`, `--searchMode=souple`, `--page`, `--per-page`, `--md`, `--json` et `--jsonl`.

Types disponibles : `ticket`, `mailstore`, `ficheCEE`, `expertDoc`, `site` et `diag`.

Les guillemets du shell permettent de transmettre une expression contenant des espaces :

```bash
pandopia search CDS-745
pandopia search CDS-745 --type=diag
pandopia search "diagnostics validés"
pandopia search "diagnostic approché" --searchMode=souple
```

### `pandopia get <catalogType> <objectId>`

Récupère un objet. Prend en charge `--params`, `--md`, `--json` et `--jsonl`.

### `pandopia create <catalogType> [options]`

Les comptes `ADMIN` avec droit d’écriture et le compte IA autorisé par OAuth2 peuvent créer et modifier
les tickets, les paramètres, les groupes de paramètres, les groupes de fichiers et leurs types.
Vérifiez le serveur actif et votre compte avec `pandopia status`. Dans un terminal,
`pandopia create ticket` demande le projet et le contenu si vous ne les avez pas indiqués.

La commande lit d’abord `pandopia params <catalogType>` sur le serveur actif. La colonne `create`
indique les champs obligatoires (`required`) et facultatifs (`optional`) pour votre compte.
Sans champ autorisé, le CLI n’envoie aucune demande de création.

Pour créer directement un ticket, indiquez au minimum le projet et le contenu.
La commande accepte aussi `CHAMP=valeur` sans les deux tirets, comme `pandopia update`.

```bash
pandopia create ticket --TICKET_PROJECT=SIP --TICKET_CONTENT="Corriger le filtre des dossiers"

pandopia create ticket --TICKET_PROJECT SIP \
  --TICKET_TITLE "Export des dossiers" \
  --TICKET_CONTENT "Ajouter la date de dépôt à l’export" \
  --TICKET_SUBTYPE feature --TICKET_URGENT --TICKET_DUEDATE 2027-01-31 --json
```

Chaque appel crée un nouveau ticket « à faire » et conserve les brouillons existants.
Le serveur déduit l’auteur et l’organisme du compte connecté. Par défaut, le ticket vous est assigné.

| Option | Valeur |
| --- | --- |
| `--TICKET_PROJECT` | Projet obligatoire, 36 caractères maximum |
| `--TICKET_CONTENT` | Contenu obligatoire |
| `--TICKET_TITLE` | Titre facultatif |
| `--TICKET_ASSIGNEE` | Adresse disponible dans `pandopia params ticket --json` |
| `--TICKET_SUBTYPE` | `bugfix` par défaut, ou `feature` |
| `--TICKET_URGENT` | Active l’urgence. Accepte aussi `true`, `false`, `1` et `0` |
| `--TICKET_DUEDATE` | Date objectif au format `AAAA-MM-JJ` ou `JJ/MM/AAAA` |

Le résultat est celui de `pandopia get ticket <id>`. L’identifiant se trouve dans
`data.id` avec `--json` et dans `id` avec `--jsonl`.

### `pandopia update <catalogType> <id> CHAMP=valeur [CHAMP=valeur ...]`

Cette commande modifie les champs fournis sur un objet existant.
Vérifiez votre compte et le serveur actif avec `pandopia status`. La colonne `update` de
`pandopia params ticket` indique les champs modifiables. Ils comprennent les sept champs de
création ci-dessus et `TICKET_STATUS`. Les brouillons, les commentaires et les tickets supprimés
sont exclus.

```bash
pandopia update ticket 12345 TICKET_TITLE=roger TICKET_STATUS="à faire"
pandopia update ticket 12345 TICKET_TITLE="Export A=B pour le projet SIP" TICKET_URGENT=false
pandopia update ticket 12345 --TICKET_TITLE "Export SIP" --TICKET_STATUS=todo --json
```

Écrivez chaque champ une seule fois, sans espaces autour du premier `=`. Les guillemets simples
ou doubles gardent une valeur avec des espaces dans un seul argument. Les autres signes `=`
font partie de la valeur. Les listes acceptent le code ou le libellé exact et unique.
Par exemple, `TICKET_STATUS=todo` et `TICKET_STATUS="à faire"` sont équivalents.

Le CLI envoie les champs fournis en un seul appel `PUT`. Pour les tickets, une valeur vide, invalide ou interdite
entraîne le rejet de la modification entière. Les règles habituelles d’historique, de notification
et de réassignation s’appliquent. Le résultat a le même format que `pandopia get ticket <id>`
et accepte `--md`, `--json` ou `--jsonl`.

### Paramètres, groupes et types de fichiers

Vérifiez `pandopia status` et les champs proposés par `pandopia params <catalogType> --json`.
Utilisez les identifiants de la base cible, renvoyés dans `data.id` avec `--json`.
Les identifiants des exemples sont à remplacer. Les codes sont immuables.

**Nouveau paramètre avec colonne en base** — appliquez le SQL sur la table métier avant
d’importer le CSV dans `/admin/parameter/import/`. Le catalogue refuse `isDBColumn`.
Pour un paramètre sans colonne, omettez ce champ.

```bash
pandopia create mapparamsgroup MAP_PARAMS_GROUP_CODE=demo MAP_PARAMS_GROUP_NAME=Démo MAP_PARAMS_GROUP_CATEGORY=Tests MAP_PARAMS_GROUP_BASENUM=100 MAP_PARAMS_GROUP_GROUPING='[{"code":"infos","name":"Infos"}]'
pandopia update mapparamsgroup 101 MAP_PARAMS_GROUP_NAME="Démonstration"
pandopia create parameter code=DEMO_LABEL inOut=demo group=infos name=Libellé type=string
pandopia list parameter --code=DEMO_LABEL
pandopia update parameter 102 name="Libellé court" order=10 fieldAttributes='{"placeholder":"Exemple"}'
pandopia get parameter 102
```

Pour une liste, passez `choices='Un|Deux'` ou `choices='{"a":"Un","b":"Deux"}'`.
Le champ `masquage` est indépendant de `fieldAttributes`. Pour effacer un masque, une unité
ou une valeur par défaut, utilisez `masquage=`, `unit=` ou `defaultValue=`.
Une mise à jour des sections remplace le tableau complet et doit conserver les sections utilisées.

Créez le groupe de fichiers avant ses types. Définissez ensuite le type par défaut du groupe.

```bash
pandopia create mapfile MAP_FILE_CODE=demo MAP_FILE_TITLE=Documents MAP_FILE_OBJECTCLASS=Modeles_Ticket
pandopia create mapfiletype MAP_FILE_TYPE_MAPFILEID=103 MAP_FILE_TYPE_CODE=piece MAP_FILE_TYPE_TITLE=Pièce MAP_FILE_TYPE_EXTENSIONS='pdf|jpg'
pandopia update mapfiletype 104 MAP_FILE_TYPE_MAX=3 MAP_FILE_TYPE_AUTOREPLACE=false
pandopia update mapfile 103 MAP_FILE_DEFAULTFILECODE=piece
```

### `pandopia history <catalogType> <objectId> <paramCode>`

Récupère l'historique d'un paramètre pour un objet. Prend en charge `--md`, `--json` et `--jsonl`.

### `pandopia logs [flags]`

Recherche dans les logs de production.

Si vous exécutez `pandopia logs` sans option, la CLI affiche le récapitulatif des paramètres au lieu d'interroger l'API.

Règle de sécurité :

- ajoutez au moins un filtre précis parmi `--search`, `--message`, `--session-id` ou `--log-code`
- les filtres `--date`, `--file-type`, `--log-level` et `--environment` seuls sont refusés pour éviter de saturer la lecture des logs

Options réservées :

- `--md`
- `--page`
- `--per-page`
- `--search`
- `--json`
- `--jsonl`

Options spécifiques prises en charge :

- `--date YYYY-MM-DD` ou `DD/MM/YYYY`
- `--search TEXT`
- `--message TEXT`
- `--session-id ID`
- `--log-code N`
- `--log-level LEVEL`
- `--file-type TYPE`
- `--environment ENV`

Exemples :

```bash
pandopia logs
pandopia logs --search "SQLSTATE"
pandopia logs --session-id abcdef12
pandopia logs --log-code 3
pandopia logs --date 2026-04-29 --log-level ERR --search "SQL"
```

## Licence

Ce projet est distribué sous licence MIT. Vous pouvez l'utiliser, le modifier, le redistribuer et l'intégrer dans d'autres projets, y compris commerciaux, sans garantie.

## Publication npm automatique

Le dépôt contient un workflow GitHub Actions qui publie automatiquement le package sur npm à chaque `push` sur la branche `main`, uniquement si la version courante de `package.json` n'existe pas encore sur npm.

La publication repose sur npm Trusted Publishing via OpenID Connect (OIDC). Aucune injection de `NPM_TOKEN` n'est nécessaire pour `npm publish`.

Points de configuration à vérifier sur npmjs.com :

- le package `@pandopia/cli` doit être relié au dépôt GitHub `pandopia/cli.pandopia.com`
- le workflow déclaré côté npm doit être `publish.yml`
- le workflow GitHub doit disposer de la permission `id-token: write`

Commandes utiles :

- `npm run publish:npm` : publie manuellement le package
- `npm run publish:ci` : vérifie si la version existe déjà, puis publie seulement si nécessaire
