import { readFile } from "node:fs/promises";

/**
 * Finds the username column in a given CSV file and returns an array of
 * usernames from that column.
 *
 * The username column must be "username" or "old_username" (case-insensitive).
 */
export async function readCsvUsernames(filePath: string): Promise<string[]> {
  // Step 1. Read the CSV file
  const csvContent = await readFile(filePath, "utf-8");

  // Step 2. Filter out empty lines and trim whitespace from each line
  const usernames = csvContent
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  // Step 3. Find the usernames column
  const usernamesColumnIndex = usernames[0]
    ?.split(",")
    .findIndex(
      (header) =>
        header.toLowerCase() === "username" ||
        header.toLowerCase() === "old_username",
    );
  if (usernamesColumnIndex === -1 || usernamesColumnIndex === undefined) {
    throw new Error("Usernames column not found in the CSV file.");
  }

  // Step 4. Extract the usernames from the specified column
  const extractedUsernames = usernames.slice(1).map((line) => {
    const username = line.split(",")[usernamesColumnIndex]?.trim();
    if (username === undefined) {
      throw new Error(
        `Username not found in line: "${line}". Please check the CSV file format.`,
      );
    }
    return username;
  });

  return extractedUsernames.filter((username) => username.length > 0);
}
