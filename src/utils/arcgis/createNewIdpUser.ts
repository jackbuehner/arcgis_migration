export interface NewIdpUser {
  email: string;
  /** The ArcGIS Online acount username */
  username: string;
  /** The username sent by the identity provider */
  idpUsername: string;
  /** The identity provider ID */
  targetUserProvider: string;
  firstname: string;
  lastname: string;
  role?: string;
  userLicenseType?: string;
  fullname?: string;
  userType?: "both";
  groups?: "";
  userCreditAssignment?: number;
  applyActUserDefaults: boolean;

  /**
   * The old username of the user, if applicable. This is used by this script
   * to migrate users from one identity provider to another. This is not
   * used by ArcGIS Online.
   */
  old_username?: string;
}

/**
 * Creates a new user in ArcGIS Online using the provided identity provider information.
 *
 * This function performs the following steps:
 * 1. Sanitizes the provided username by removing unsupported characters and truncating it to 124 characters.
 * 2. Checks the sanitized username against ArcGIS Online to ensure it is valid and unique, adjusting it if necessary.
 * 3. Sends a request to ArcGIS Online to create the new user with the adjusted username and provided identity provider information.
 *
 * The function will fail to create the user is the username is invalid or is already in use, which is why
 * we check the username first.
 *
 * The function will fail to create the user if the idpUsername is already in use.
 *
 * @param newIdpUser
 * @param token
 * @returns
 */
export async function createNewIdpUser(
  newIdpUser: NewIdpUser,
  token: string,
  ARCGIS_ORGANIZATION_ID: string,
): Promise<{ success: boolean | "conflict"; username: string }> {
  // Step 0. Check if a user with the same idpUsername already exists in ArcGIS Online.
  const existingIdpUser = await checkForExistingIdpUser(
    newIdpUser.idpUsername,
    token,
    ARCGIS_ORGANIZATION_ID,
    newIdpUser.targetUserProvider,
  );
  if (existingIdpUser.exists) {
    return {
      success: "conflict",
      username: existingIdpUser.username,
    };
  }

  // Step 1. Remove all unsupported characters from the username
  //         and truncate to 124 characters.
  const unsupportedChars = /[^a-zA-Z0-9_.@ ]/g;
  const sanitizedUsername = newIdpUser.username
    .replace(unsupportedChars, "")
    .replaceAll(" ", "_")
    .substring(0, 124);

  // Step 2. Check the username, adjusting it as necessary to ensure it is valid and unique.
  const checkUsernameUrl = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/community/checkUsernames`,
  );
  checkUsernameUrl.searchParams.set("f", "json");
  checkUsernameUrl.searchParams.set("usernames", sanitizedUsername);
  checkUsernameUrl.searchParams.set("token", token);
  const adjustedUsername = await fetch(checkUsernameUrl.toString(), {
    method: "POST",
    headers: {
      referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
    },
  })
    .then(async (response) => {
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
        !("usernames" in data) ||
        !Array.isArray(data.usernames) ||
        data.usernames.length === 0 ||
        typeof data.usernames[0] !== "object" ||
        data.usernames[0] === null ||
        !("suggested" in data.usernames[0]) ||
        typeof data.usernames[0].suggested !== "string"
      ) {
        throw new Error(
          "Invalid response from ArcGIS Online: " + JSON.stringify(data),
        );
      }

      return data.usernames[0].suggested as string;
    });

  // Step 3. Add the user to the ArcGIS Online organization.

  const searchParams = new URLSearchParams();
  searchParams.set("f", "json");
  searchParams.set(
    "invitationList",
    JSON.stringify({
      invitations: [
        {
          ...newIdpUser,
          username: adjustedUsername,
          fullname:
            newIdpUser.fullname ??
            `${newIdpUser.firstname} ${newIdpUser.lastname}`,
        },
      ],
    }),
  );
  searchParams.set("message", "ArcGIS Online Invitation");
  searchParams.set("token", token);

  return fetch(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/portals/self/invite?${searchParams}`,
    {
      method: "POST",
      headers: {
        referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
      },
    },
  )
    .then(async (response) => {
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
        typeof data.success !== "boolean" ||
        !("notInvited" in data) ||
        !Array.isArray(data.notInvited)
      ) {
        throw new Error(
          "Invalid response from ArcGIS Online: " + JSON.stringify(data),
        );
      }

      return {
        success: data.success === true && data.notInvited.length === 0,
        username: adjustedUsername,
      };
    });
}

/**
 * Checks whether a user with the given identity provider username already exists in ArcGIS Online.
 *
 * Unfortunately, ArcGIS Online does not populate the idpUsername field when responding via the
 * all users search endpoint, so we have to access user info from the plain users endpoint
 * and paginate through all users to find the idpUsername.
 *
 * @param idpUsername The identity provider username to check for existence.
 * @param token The ArcGIS Online API token to use for authentication.
 * @param ARCGIS_ORGANIZATION_ID The ArcGIS Online organization ID.
 * @param provider The ID of the OIDC provider.
 */
async function checkForExistingIdpUser(
  idpUsername: string,
  token: string,
  ARCGIS_ORGANIZATION_ID: string,
  provider: string,
) {
  const allUsersUrl = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/portals/self/users`,
  );
  allUsersUrl.searchParams.set("f", "json");
  allUsersUrl.searchParams.set("token", token);
  allUsersUrl.searchParams.set("num", "100"); // this is the ArcGIS max number of users per page
  allUsersUrl.searchParams.set("start", "1"); // start at the first user
  allUsersUrl.searchParams.set("provider", provider); // we do not care about users linked to other providers

  // paginate through all users until we find the idpUsername or reach the end of the list
  while (true) {
    const response = await fetch(allUsersUrl.href, {
      method: "GET",
      headers: {
        Accept: "application/json",
        referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
      },
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `Invalid response from ArcGIS Online: ${response.status} ${response.statusText} - ${text}`,
      );
    }

    const data = await response.json();

    if (
      typeof data !== "object" ||
      data === null ||
      !("users" in data) ||
      !Array.isArray(data.users)
    ) {
      throw new Error(
        "Invalid response from ArcGIS Online: " + JSON.stringify(data),
      );
    }

    // check if any of the users have the idpUsername
    for (const user of data.users) {
      if (
        typeof user === "object" &&
        user !== null &&
        "idpUsername" in user &&
        user.idpUsername === idpUsername
      ) {
        return {
          exists: true,
          username: user.username,
        };
      }
    }

    // go to the next page of users
    if (
      !("nextStart" in data) ||
      typeof data.nextStart !== "number" ||
      data.nextStart === -1
    ) {
      break; // no more users to check
    }
    allUsersUrl.searchParams.set("start", data.nextStart.toString());
  }

  return {
    exists: false,
  };
}
