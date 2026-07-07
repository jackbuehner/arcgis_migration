import { parse } from "csv-parse";
import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { migrateUserContent } from "../utils/arcgis/index.ts";
import { drawProgressBar } from "../utils/drawProgressBar.ts";

export async function reassignUserContent(
  rl: ReturnType<typeof createInterface>,
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  csvString?: string,
  outputFilePath = "out__reassign_results.csv",
  removeOldUsernamePrefixFromFolders = true, // when transferring content, remove the old username prefix from folder names
) {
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

  // Step 1. Read the CSV file and parse it into an array of objects
  const userMappings: {
    old_username: string;
    new_username: string;
    idp_username?: string;
  }[] = [];
  for await (const record of parser) {
    if (!record.old_username || !record.new_username) {
      console.error(
        `  Skipping record due to missing required fields: ${JSON.stringify(record)}`,
      );
      continue;
    }
    userMappings.push({
      old_username: record.old_username,
      new_username: record.new_username,
      idp_username: record.idp_username || undefined,
    });
  }

  // Step 2. Reassign content for each user mapping
  console.log(
    `\nReassigning content for ${userMappings.length} user${userMappings.length === 1 ? "" : "s"} in ArcGIS Online...`,
  );
  const results: {
    idp_username?: string;
    new_username: string;
    old_username: string;
    success: boolean;
  }[] = [];
  drawProgressBar(0, userMappings.length);
  for await (const mapping of userMappings) {
    console.log(`  ${mapping.old_username} → ${mapping.new_username}`);
    const success = await migrateUserContent(
      mapping.old_username,
      mapping.new_username,
      removeOldUsernamePrefixFromFolders,
      API_KEY,
      ARCGIS_ORGANIZATION_ID,
    );
    results.push({
      idp_username: mapping.idp_username,
      new_username: mapping.new_username,
      old_username: mapping.old_username,
      success,
    });

    drawProgressBar(results.length, userMappings.length);
  }

  // Step 3. Write the results to a CSV file
  const resultsCsv = `idp_username,new_username,old_username,success\n${results.map((r) => `${r.idp_username || ""},${r.new_username},${r.old_username},${r.success}`).join("\n")}`;
  await writeFile(outputFilePath, resultsCsv, "utf-8");

  return {
    reassignedCount: results.filter((result) => result.success).length,
    failedCount: results.filter((result) => !result.success).length,
    resultsListPath: outputFilePath,
    results,
  };
}
