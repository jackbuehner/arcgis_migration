import "dotenv/config";
import { createInterface } from "node:readline/promises";

const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
});

let task:
  | "exit"
  | "migrate"
  | "reassign"
  | "disable"
  | "oidc-create"
  | "archive"
  | "delete" = "exit";
try {
  const questionResponse = await rl.question(
    `This script allows you to perform the following actions in bulk:
1.  (disable) Bulk disable logins for ArcGIS Online users who are members
    of your organization.
2.  (oidc-create) Bulk create OpenID Connect users in your ArcGIS Online
    organization.
3.  (reassign) Reassign content, folders, and groups from one member of your
    ArcGIS Online organiation to another member in your ArcGIS Online
    organization.
4.  (delete) Delete users from your ArcGIS Online organization.
5.  (migrate) Creates a new OpenID Connect user in your ArcGIS Online organization,
    reassigns all content, folders, and groups from an existing member of your
    ArcGIS Online organization to the new OpenID Connect user, disables the
    existing member's login, and if deletes the existing member (if possible)
    from your ArcGIS Online organization.
6.  (archive) Archive content, folders, and groups from multiple members of
    your ArcGIS Online organization. Their ownership will be transferred to a
    single member of your ArcGIS Online organization.
7.  (exit) Exit the script.

What would you like to do? \n(disable, oidc-create, reassign, delete, migrate, archive, or exit): `,
  );
  if (
    questionResponse === "disable" ||
    questionResponse === "oidc-create" ||
    questionResponse === "reassign" ||
    questionResponse === "delete" ||
    questionResponse === "migrate" ||
    questionResponse === "archive" ||
    questionResponse === "exit"
  ) {
    task = questionResponse;
  } else {
    throw new Error(
      'Invalid input. Please enter "migrate", "reassign", or "exit".',
    );
  }

  if (task === "exit") {
    throw new Error("exit");
  }
} catch (error) {
  if (error instanceof Error) {
    if (error.message === "Aborted with Ctrl+C") {
      console.log("exit");
    } else if (error.message === "exit") {
      // do not show additional message
    } else {
      console.error("  " + error.message);
    }
  }

  rl.close();
  process.exit(1);
}

const ARCGIS_ORGANIZATION_ID =
  process.env.ARCGIS_ORGANIZATION_ID ??
  (await rl.question(
    "Enter your ArcGIS Online organization ID (e.g., 'furman'): ",
  ));
const API_KEY =
  process.env.API_KEY ??
  (await rl.question(
    "Enter your ArcGIS Online API key. It must have full administrative privileges: ",
  ));
const OIDC_PROVIDER_ID =
  process.env.OIDC_PROVIDER_ID ??
  (task === "oidc-create" || task === "migrate"
    ? await rl.question(
        "Enter your ArcGIS Online OpenID Connect provider ID (e.g., 'oidc_9YxrkXuSldYiYwGK'): ",
      )
    : "");

if (task === "disable" || task === "migrate") {
  console.log(
    "\n┌──────────────────────────────────────────────────────────────────────────────┐",
  );
  console.log(
    "│  disable                                                                     │",
  );
  console.log(
    "└──────────────────────────────────────────────────────────────────────────────┘\n",
  );
  const disableModule = await import("./tasks/disable.ts");
  await disableModule.disableUsers(rl, API_KEY, ARCGIS_ORGANIZATION_ID);
}

if (task === "oidc-create" || task === "migrate") {
  console.log(
    "\n┌──────────────────────────────────────────────────────────────────────────────┐",
  );
  console.log(
    "│  oidc-create                                                                 │",
  );
  console.log(
    "└──────────────────────────────────────────────────────────────────────────────┘\n",
  );
  const oidcCreateModule = await import("./tasks/oidc-create.ts");
  const oidcResults = await oidcCreateModule.createOidcUsers(
    rl,
    API_KEY,
    ARCGIS_ORGANIZATION_ID,
    OIDC_PROVIDER_ID,
  );

  if (oidcResults.failedCount > 0) {
    console.error(
      `Failed to create ${oidcResults.failedCount} user${oidcResults.failedCount === 1 ? "" : "s"}. See ${oidcResults.resultsListPath} for details.`,
    );

    if (task === "migrate") {
      throw new Error(
        "Cannot continue with migration because some OIDC users failed to be created. Please fix the issues and try again.",
      );
    }
  }
}

if (task === "reassign" || task === "migrate") {
  console.log(
    "\n┌──────────────────────────────────────────────────────────────────────────────┐",
  );
  console.log(
    "│  reassign                                                                    │",
  );
  console.log(
    "└──────────────────────────────────────────────────────────────────────────────┘\n",
  );
  const reassignModule = await import("./tasks/reassign.ts");
  const reassignResults = await reassignModule.reassignUserContent(
    rl,
    API_KEY,
    ARCGIS_ORGANIZATION_ID,
  );

  if (reassignResults.failedCount > 0) {
    console.error(
      `Failed to reassign content for ${reassignResults.failedCount} user${reassignResults.failedCount === 1 ? "" : "s"}. See ${reassignResults.resultsListPath} for details.`,
    );

    if (task === "migrate") {
      throw new Error(
        "Cannot continue with migration because some user content failed to be reassigned. Please fix the issues and try again.",
      );
    }
  }
}

// TODO: once confident that everything works, also delete afer migrations
if (task === "delete") {
  console.log(
    "\n┌──────────────────────────────────────────────────────────────────────────────┐",
  );
  console.log(
    "│  delete                                                                      │",
  );
  console.log(
    "└──────────────────────────────────────────────────────────────────────────────┘\n",
  );
  const deleteModule = await import("./tasks/delete.ts");
  const deleteResults = await deleteModule.deleteUsers(
    rl,
    API_KEY,
    ARCGIS_ORGANIZATION_ID,
  );

  if (deleteResults.failedCount > 0) {
    console.error(
      `Failed to delete ${deleteResults.failedCount} user${deleteResults.failedCount === 1 ? "" : "s"}. See ${deleteResults.resultsListPath} for details.`,
    );
  }
}

if (task === "archive") {
  console.log(
    "\n┌──────────────────────────────────────────────────────────────────────────────┐",
  );
  console.log(
    "│  archive                                                                     │",
  );
  console.log(
    "└──────────────────────────────────────────────────────────────────────────────┘\n",
  );
  const archiveModule = await import("./tasks/archive.ts");
  const archiveResult = await archiveModule.archiveUsers(
    rl,
    API_KEY,
    ARCGIS_ORGANIZATION_ID,
  );
  if (archiveResult.delete) {
    if (archiveResult.delete.failedCount > 0) {
      console.error(
        `Failed to delete ${archiveResult.delete.failedCount} user${archiveResult.delete.failedCount === 1 ? "" : "s"}. See ${archiveResult.delete.resultsListPath} for details.`,
      );
    }
  }
  if (archiveResult.reassign.failedCount > 0) {
    console.error(
      `Failed to reassign content for ${archiveResult.reassign.failedCount} user${archiveResult.reassign.failedCount === 1 ? "" : "s"}. See ${archiveResult.reassign.resultsListPath} for details.`,
    );
  }
}

rl.close();
