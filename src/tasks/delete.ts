import { parse } from "csv";
import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { deleteUser } from "../utils/arcgis/index.ts";
import { drawProgressBar } from "../utils/drawProgressBar.ts";

export async function deleteUsers(
  rl: ReturnType<typeof createInterface>,
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  csvString?: string,
  outputFilePath = "out__delete_results.csv",
) {
  console.warn(
    "Delete: Not yet implemented. This function will delete users from ArcGIS Online.",
  );

  if (!csvString) {
    const mapCsvPath =
      process.env.REASSIGN_USER_CONTENT_CSV_PATH ||
      (await rl.question(
        "Enter the path to the CSV file containing the user content reassignment mappings: ",
      ));

    console.log(`Reading reassignment mapping file: ${mapCsvPath}`);
    csvString = await readFile(mapCsvPath, "utf-8");
  } else {
    console.log("Using reassignment mapping from provided CSV string.");
  }
  const parser = parse(csvString, { bom: true, columns: true });

  // Step 1. Read the CSV file and parse it into an array of usernames to delete
  const usernamesToDelete: string[] = [];
  for await (const record of parser) {
    if (!record.old_username) {
      console.error(
        `  Skipping record due to missing required field 'old_username': ${JSON.stringify(record)}`,
      );
      continue;
    }
    usernamesToDelete.push(record.old_username);
  }

  // Step 2. Delete each user
  console.log(
    `\nDeleting ${usernamesToDelete.length} user${usernamesToDelete.length === 1 ? "" : "s"} in ArcGIS Online...`,
  );
  drawProgressBar(0, usernamesToDelete.length);

  const results: {
    username: string;
    success: boolean;
  }[] = [];
  for await (const username of usernamesToDelete) {
    try {
      console.log(`  Deleting user: ${username}`);

      const result = await deleteUser(
        username,
        API_KEY,
        ARCGIS_ORGANIZATION_ID,
      );
      results.push({ username, success: result });
    } catch (error) {
      console.error(`    Error deleting user ${username}: ${error}`);
      results.push({ username, success: false });
    }

    drawProgressBar(results.length, usernamesToDelete.length);
  }

  // Step 3. Write results to output file
  const outputCsvString =
    "username,success\n" +
    results.map((result) => `${result.username},${result.success}`).join("\n");
  await writeFile(outputFilePath, outputCsvString);
  console.log(`\nResults written to ${outputFilePath}`);

  return {
    deletedCount: results.filter((result) => result.success).length,
    failedCount: results.filter((result) => !result.success).length,
    resultsListPath: outputFilePath,
    results,
  };
}
