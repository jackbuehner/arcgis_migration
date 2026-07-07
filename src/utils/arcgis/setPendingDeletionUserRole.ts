const PENDING_DELETION_ROLE_ID = "4cJqqI8uFiWcfuBK"; // "Pending Deletion" role (Furman-specific)

export async function setPendingDeletionUserRole(
  username: string,
  token: string,
  ARCGIS_ORGANIZATION_ID: string,
) {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/portals/self/updateUserRole`,
  );
  url.searchParams.set("f", "json");
  url.searchParams.set("user", username);
  url.searchParams.set("role", PENDING_DELETION_ROLE_ID);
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
          `Failed to set role for user ${username}: ${response.status} ${response.statusText} - ${text}`,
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
    .then((data) => {
      if (
        typeof data !== "object" ||
        data === null ||
        !("success" in data) ||
        typeof data.success !== "boolean"
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(data)}`,
        );
      }

      return data.success;
    });
}
