# ArcGIS Online Migration Tool

A Node.js CLI for bulk-managing users in an ArcGIS Online organization. Built to migrate existing members from a legacy identity provider to OpenID Connect (OIDC).

## Operations

| Command | Description |
|---|---|
| `migrate` | Full pipeline: disable → oidc-create → reassign → delete |
| `disable` | Disable login for a list of users and set their role to "Pending Deletion" |
| `oidc-create` | Create new OIDC-linked users from a CSV |
| `reassign` | Reassign content, folders, and groups from old usernames to new usernames |
| `delete` | Delete users from the organization *(not yet implemented)* |

## Prerequisites

- Node.js with native TypeScript support (v22.6+ or v23+)
- An ArcGIS Online API key with full administrative privileges

## Setup

Install dependencies:

```sh
npm install
```

Create a `.env` file in the project root (copy the example below and fill in your values):

```env
ARCGIS_ORGANIZATION_ID=your-org-id
API_KEY=your-api-key
OIDC_PROVIDER_ID=oidc_xxxxxxxxxxxx

# Optional: pre-fill CSV paths to skip interactive prompts
DISABLE_USERS_CSV_PATH=./migration.csv
CREATE_OIDC_USERS_CSV_PATH=./migration.csv
REASSIGN_USER_CONTENT_CSV_PATH=./out__oidc_create_results.csv
```

> **Warning:** Never commit your `.env` file. It is already listed in `.gitignore`.

## Running

```sh
node src/index.ts
```

The script prompts for an operation and any required inputs not already set in `.env`.

## CSV Formats

### Migration / OIDC-create input (`migration.csv`)

Used by `disable`, `oidc-create`, and `migrate`.

```csv
old_username,firstname,lastname,email,idp_username
oldusername,Jack,Buehner,jack.buehner@example.com,jbuehner@example.cm=om
```

| Column | Required | Description |
|---|---|---|
| `old_username` | Yes | Existing ArcGIS Online username |
| `firstname` | Yes | First name for the new OIDC account |
| `lastname` | Yes | Last name for the new OIDC account |
| `email` | Yes | Email for the new OIDC account |
| `idp_username` | Yes | Username as sent by the identity provider |

### Reassign input

Used by the `reassign` operation. This is automatically produced by `oidc-create` as `out__oidc_create_results.csv`.

```csv
idp_username,new_username,old_username,success
jbuehner@example.com,Jack_Buehner,oldusername,true
```

## Output Files

| File | Produced by | Description |
|---|---|---|
| `out__oidc_create_results.csv` | `oidc-create` | Result of each OIDC user creation attempt |
| `out__reassign_results.csv` | `reassign` | Result of each content reassignment |
| `out__disable_failures.txt` | `disable` | Usernames that failed to be disabled |

## Project Structure

```
src/
  index.ts              # CLI entry point and task orchestration
  tasks/
    disable.ts          # Bulk disable + set "Pending Deletion" role
    oidc-create.ts      # Bulk OIDC user creation
    reassign.ts         # Bulk content/folder/group reassignment
    delete.ts           # User deletion (stub)
  utils/
    arcgis/
      createNewIdpUser.ts       # ArcGIS REST API: create OIDC user
      disableUser.ts            # ArcGIS REST API: disable login
      migrateUserContent.ts     # ArcGIS REST API: reassign content
      setPendingDeletionUserRole.ts
    drawProgressBar.ts
    readCsvUsernames.ts
```