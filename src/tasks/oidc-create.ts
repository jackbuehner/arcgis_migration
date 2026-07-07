import { parse } from "csv-parse";
import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { createNewIdpUser, type NewIdpUser } from "../utils/arcgis/index.ts";
import { drawProgressBar } from "../utils/drawProgressBar.ts";

export async function createOidcUsers(
  rl: ReturnType<typeof createInterface>,
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  OIDC_PROVIDER_ID: string,
) {
  const migrationFilePath =
    process.env.CREATE_OIDC_USERS_CSV_PATH ??
    (await rl.question(
      "Enter the path to the CSV file containing the OIDC users to create: ",
    ));

  // Step 1. Read the CSV file and parse it into an array of NewIdpUser objects
  console.log(`Reading migration file: ${migrationFilePath}`);
  const csvString = await readFile(migrationFilePath, "utf-8");
  const parser = parse(csvString, { bom: true, columns: true });

  const newIdpUsers: NewIdpUser[] = [];
  for await (const record of parser) {
    if (
      !record.firstname ||
      !record.lastname ||
      !record.email ||
      !record.idp_username
    ) {
      console.error(
        `Skipping record due to missing required fields: ${JSON.stringify(record)}`,
      );
      continue;
    }

    newIdpUsers.push({
      firstname: record.firstname,
      lastname: record.lastname,
      email: record.email,
      idpUsername: record.idp_username,
      username: record.firstname + " " + record.lastname,
      old_username: record.old_username || undefined,
      targetUserProvider: OIDC_PROVIDER_ID,
      applyActUserDefaults: true,
    });
  }

  // Step 2. Create the new OIDC users in ArcGIS Online
  console.log(
    `\nCreating ${newIdpUsers.length} OIDC users in ArcGIS Online...`,
  );
  const results: {
    idp_username: string;
    new_username: string;
    old_username?: string;
    success: boolean | "conflict";
  }[] = [];
  drawProgressBar(0, newIdpUsers.length);
  for await (const newIdpUser of newIdpUsers) {
    console.log(`  Creating user: ${newIdpUser.idpUsername}`);
    const result = await createNewIdpUser(
      newIdpUser,
      API_KEY,
      ARCGIS_ORGANIZATION_ID,
    );
    results.push({
      idp_username: newIdpUser.idpUsername,
      new_username: result.username,
      old_username: newIdpUser.old_username,
      success: result.success,
    });

    drawProgressBar(results.length, newIdpUsers.length);
  }

  // Step 3. Write the results to a CSV file
  const resultsCsv = `idp_username,new_username,old_username,success\n${results.map((r) => `${r.idp_username},${r.new_username},${r.old_username || ""},${r.success}`).join("\n")}`;
  await writeFile("out__oidc_create_results.csv", resultsCsv, "utf-8");

  return {
    createdCount: results.filter((result) => result.success).length,
    conflictCount: results.filter((result) => result.success === "conflict")
      .length,
    failedCount: results.filter((result) => !result.success).length,
    resultsListPath: "out__oidc_create_results.csv",
    results,
  };
}
