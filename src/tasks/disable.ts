import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import {
  disableUser,
  setPendingDeletionUserRole,
} from "../utils/arcgis/index.ts";
import { drawProgressBar, readCsvUsernames } from "../utils/index.ts";

export async function disableUsers(
  rl: ReturnType<typeof createInterface>,
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
) {
  const csvFilePath =
    process.env.DISABLE_USERS_CSV_PATH ??
    (await rl.question(
      "Enter the path to the CSV file containing the usernames to disable: ",
    ));

  const usernamesToDisable = await readCsvUsernames(csvFilePath);

  let failures: string[] = [];
  console.log(
    `Disabling login permission for ${usernamesToDisable.length} users in ArcGIS Online...`,
  );
  try {
    drawProgressBar(0, usernamesToDisable.length);
    for (const username of usernamesToDisable) {
      try {
        console.log(`  Disabling user: ${username}`);
        const success = await disableUser(
          username,
          API_KEY,
          ARCGIS_ORGANIZATION_ID,
        );
        if (!success) {
          throw new Error(`Failed to disable user: ${username}`);
        }
        drawProgressBar(
          usernamesToDisable.indexOf(username) + 1,
          usernamesToDisable.length,
        );
      } catch (error) {
        console.error(`    Error disabling user ${username}:`, error);
        failures.push(username);
      }
    }
  } catch (error) {
    console.error("Error disabling users:", error);
  }

  // write the failures to a file
  if (failures.length > 0) {
    await writeFile("out__disable_failures.txt", failures.join("\n"), "utf-8");
    console.log(
      `Disabled ${usernamesToDisable.length - failures.length} users successfully.`,
    );
    console.log(
      `Failed to disable ${failures.length} users. See out__disable_failures.txt for details.`,
    );
  }

  // change the role of the disabled users to "Pending Deletion"
  console.log("\nSetting role of disabled users to 'Pending Deletion'...");
  drawProgressBar(0, usernamesToDisable.length);
  for (const username of usernamesToDisable) {
    try {
      console.log(`  Setting role for user: ${username}`);
      await setPendingDeletionUserRole(
        username,
        API_KEY,
        ARCGIS_ORGANIZATION_ID,
      );
    } catch (error) {
      console.error(`    Error setting role for user ${username}:`, error);
    }

    drawProgressBar(
      usernamesToDisable.indexOf(username) + 1,
      usernamesToDisable.length,
    );
  }

  return {
    disabledCount: usernamesToDisable.length - failures.length,
    failedCount: failures.length,
    failures,
    failuresListPath: "out__disable_failures.txt",
  };
}
