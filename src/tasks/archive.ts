import { createInterface } from "node:readline/promises";
import { readCsvUsernames } from "../utils/index.ts";
import { deleteUsers } from "./delete.ts";
import { reassignUserContent } from "./reassign.ts";

export async function archiveUsers(
  rl: ReturnType<typeof createInterface>,
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
) {
  const usernamesToArchiveCsvPath =
    process.env.ARCHIVE_USERNAMES_CSV_PATH ||
    (await rl.question(
      "Enter the path to the CSV file containing the usernames of the members to archive: ",
    ));

  const destinationUsername =
    process.env.ARCHIVE_USERNAME ||
    (await rl.question(
      "Enter the username of the member to whom the content will be transferred: ",
    ));

  const shouldAlsoDelete = await rl.question(
    "Do you also want to delete the users after archiving their content? (yes/no): ",
  );
  if (
    shouldAlsoDelete.toLowerCase() !== "yes" &&
    shouldAlsoDelete.toLowerCase() !== "no"
  ) {
    console.error("Invalid input. Please enter 'yes' or 'no'.");
    process.exit(1);
  }

  const usernamesToArchive = await readCsvUsernames(usernamesToArchiveCsvPath);
  console.log(
    `\n Preparing to archiving content for ${usernamesToArchive.length} user${usernamesToArchive.length === 1 ? "" : "s"} in ArcGIS Online...`,
  );

  const usernamesToArchiveCsvString =
    "old_username,new_username\n" +
    usernamesToArchive
      .map((username) => `${username},${destinationUsername}`)
      .join("\n");

  const reassignResults = await reassignUserContent(
    rl,
    API_KEY,
    ARCGIS_ORGANIZATION_ID,
    usernamesToArchiveCsvString,
    "out__archive__reassign_results.csv",
    false, // we want to keep the old username prefix since we are archiving multiple users into a single user's account
  );
  if (reassignResults.failedCount > 0) {
    console.error(
      `\nFailed to reassign content for ${reassignResults.failedCount} user${reassignResults.failedCount === 1 ? "" : "s"}. Please check the results file at ${reassignResults.resultsListPath} for details.`,
    );

    if (shouldAlsoDelete.toLowerCase() === "yes") {
      console.error(
        "Cannot continue with deletion because some user content failed to be reassigned. Please fix the issues and try again.",
      );
      process.exit(1);
    }
  }

  let deleteResults: Awaited<ReturnType<typeof deleteUsers>> | undefined;
  if (shouldAlsoDelete.toLowerCase() === "yes") {
    const deleteResults = await deleteUsers(
      rl,
      API_KEY,
      ARCGIS_ORGANIZATION_ID,
      usernamesToArchiveCsvString,
      "out__archive__delete_results.csv",
    );
    console.log(
      `\nDeleted ${deleteResults.deletedCount} user${deleteResults.deletedCount === 1 ? "" : "s"} and failed to delete ${deleteResults.failedCount} user${deleteResults.failedCount === 1 ? "" : "s"}.`,
    );
  }

  return {
    reassign: reassignResults,
    delete: deleteResults,
  };
}
