/**
 * Deletes a user in ArcGIS Online.
 *
 * @returns Whether the user was successfully deleted (true) or not (false).
 */
export async function deleteUser(
  username: string,
  token: string,
  ARCGIS_ORGANIZATION_ID: string,
): Promise<boolean> {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/community/users/${username}/delete`,
  );
  url.searchParams.set("f", "json");
  url.searchParams.set("token", token);

  return fetch(url.href, {
    method: "POST",
    headers: {
      Accept: "application/json",
      referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
    },
  })
    .then(async (response) => {
      if (!response.ok) {
        const text = await response.text();
        throw new Error(
          `Failed to delete user ${username}: ${response.status} ${response.statusText} - ${text}`,
        );
      }

      if (response.headers.get("content-type")?.includes("application/json")) {
        return response.json();
      }

      const text = await response.text();
      throw new Error(
        `Invalid response from ArcGIS Online: ${response.status} ${response.statusText} - ${text}`,
      );
    })
    .then((json) => {
      if ("error" in json && json.error) {
        throw new Error(
          `Error deleting user ${username}: ${JSON.stringify(json.error)}`,
        );
      }

      return json.success;
    });
}
