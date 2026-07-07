import { PromiseQueue } from "../index.ts";

/**
 * Migrates all content from one ArcGIS Online user to another.
 *
 * Folder structure is preserved. All folders a prefixed with the username of
 * the user whose content is being migrated. For example, if the user "Jack_Buehner"
 * has a folder named "MyFolder", it will be migrated to the target user as "Jack_Buehner_MyFolder".
 * The root folder will be migrated to the target user as "Jack_Buehner_root".
 *
 * Groups are also migrated. The target user will be added to all groups
 * of which the source user is a member. The target user will be added to the groups
 * with the same role as the source user. If the target user is already a member of a group,
 * their role will be updated to match the source user's role.
 */
export async function migrateUserContent(
  from: string,
  to: string,
  removeUsernamePrefix = false,
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
) {
  const getContentToTransfer = getUserContent.bind(
    null,
    API_KEY,
    ARCGIS_ORGANIZATION_ID,
    from,
  );

  // Step 1. Transfer group ownership and replicate group memberships.
  let deletedGroupIds = new Set<string>();
  try {
    const groupMembershipMigrationResult = await migrateGroupMemberships(
      API_KEY,
      ARCGIS_ORGANIZATION_ID,
      from,
      to,
      true, // since there is a 512 group limit, delete single-user groups
    );
    if (!groupMembershipMigrationResult.success) {
      console.error(
        `Failed to migrate group memberships from user ${from} to user ${to}`,
      );
      return false;
    }
    deletedGroupIds = groupMembershipMigrationResult.deletedGroupIds;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes(
        '{"code":400,"messageCode":"COM_0018","message":"User does not exist or is inaccessible.","details":[]}',
      )
    ) {
      return true; // user does not exist
    }

    throw error;
  }

  // ArcGIS Online caps reassignItems at 100 items per call.
  const REASSIGN_BATCH_SIZE = 100;

  const reassignItemBatch = async (
    itemIds: string[],
    folderName: string,
    logLabel: string,
  ): Promise<boolean> => {
    let attempt = 0;
    const maxAttempts = 3;
    let transferResult: boolean | undefined = undefined;
    while (attempt < maxAttempts) {
      attempt++;

      await new Promise((resolve) =>
        setTimeout(resolve, 1000 * (attempt - 1) ** 2),
      );

      try {
        transferResult = await reassignItems(
          API_KEY,
          ARCGIS_ORGANIZATION_ID,
          from,
          to,
          itemIds,
          folderName,
        );
      } catch (error) {
        if (attempt === maxAttempts) {
          console.error(
            `Failed to transfer items \`${itemIds.join(", ")}\` in folder ${logLabel} for user ${to}:`,
            error,
          );
          return false;
        }
      }
    }
    return !!transferResult;
  };

  const transferItemsWithRetries = async (
    itemIds: string[],
    folder?: { id: string; title: string },
  ) => {
    const folderName = folder
      ? removeUsernamePrefix
        ? folder.title
        : `${from}__${folder.title}`
      : removeUsernamePrefix
        ? "/"
        : `${from}`;

    // Items shared with a group that has the shared update capability
    // cannot be reassigned to a different owner while still shared with that
    // group. Record each item's groups, unshare it from them, then re-share
    // it with the target user once the transfer succeeds. Groups that were
    // deleted in Step 1 (single-user groups owned by `from`) are excluded
    // since they no longer exist.
    const itemGroups = await Promise.all(
      itemIds.map(async (itemId) => {
        const groupIds = (
          await getItemGroups(API_KEY, ARCGIS_ORGANIZATION_ID, itemId)
        ).filter((groupId) => !deletedGroupIds.has(groupId));
        if (groupIds.length > 0) {
          const unshareResult = await unshareItemFromGroups(
            API_KEY,
            ARCGIS_ORGANIZATION_ID,
            from,
            itemId,
            groupIds,
          );
          if (!unshareResult) {
            console.error(
              `Failed to unshare item ${itemId} from groups ${groupIds.join(", ")} before transfer`,
            );
          }
        }
        return { itemId, groupIds };
      }),
    );

    const logLabel = folder ? folder.title : "/";
    for (let i = 0; i < itemIds.length; i += REASSIGN_BATCH_SIZE) {
      const batch = itemIds.slice(i, i + REASSIGN_BATCH_SIZE);
      const batchResult = await reassignItemBatch(batch, folderName, logLabel);
      if (!batchResult) {
        console.error(
          `Failed to transfer folder items for user ${from} to ${to}. Items: ${batch.join(", ")}`,
        );
        return false;
      }
    }

    // Re-share transferred items with the groups that originally had access
    await Promise.all(
      itemGroups
        .filter(({ groupIds }) => groupIds.length > 0)
        .map(async ({ itemId, groupIds }) => {
          const reshareResult = await shareItemWithGroups(
            API_KEY,
            ARCGIS_ORGANIZATION_ID,
            to,
            itemId,
            groupIds,
          );
          if (!reshareResult) {
            console.error(
              `Failed to re-share item ${itemId} with groups ${groupIds.join(", ")} after transfer`,
            );
          }
        }),
    );

    return true;
  };

  // Step 2. Transfer all content
  const { folders: foldersToMove, items: rootFolderItems } =
    await getContentToTransfer();

  const fetchQueue = new PromiseQueue(5);
  const transferResults = await Promise.all([
    // Step 2a. Transfer root folder content
    (async () => {
      if (rootFolderItems.length === 0) {
        return true;
      }

      console.log(`    - root (${rootFolderItems.length})`);
      const transferResult = await fetchQueue.add(async () => {
        return await transferItemsWithRetries(
          rootFolderItems.map((item) => item.id),
        );
      });
      if (!transferResult) {
        console.error(`Failed to transfer root folder items for user ${to}`);
        return false;
      }
      return true;
    })(),

    // Step 2b. Transfer all other folders
    ...foldersToMove.map((folder) =>
      fetchQueue.add(async () => {
        const { items: folderItems } = await getContentToTransfer(folder.id);
        if (folderItems.length === 0) {
          return true;
        }

        console.log(`    - ${folder.title} (${folderItems.length})`);
        const transferResult = transferItemsWithRetries(
          folderItems.map((item) => item.id),
          folder,
        );
        if (!transferResult) {
          console.error(
            `Failed to transfer "${folder.title}" folder items for user ${to}`,
          );
          return false;
        }
        return true;
      }),
    ),
  ]);
  if (transferResults.some((result) => !result)) {
    console.error(`Failed to transfer folder items for user ${from} to ${to}`);
    return false;
  }

  // Step 3. Delete all empty folders from the source user.
  const folderDeleteResults = await Promise.all(
    foldersToMove.map((folder) =>
      fetchQueue.add(async () => {
        // confirm the folder is empty
        const { items: folderItems } = await getContentToTransfer(folder.id);
        if (folderItems.length > 0) {
          console.error(
            `    > Folder ${folder.title} is not empty after transferring items.`,
          );
          return false;
        }

        const deleteResult = await deleteUserFolder(
          API_KEY,
          ARCGIS_ORGANIZATION_ID,
          from,
          folder.id,
        );
        if (!deleteResult) {
          console.warn(
            `Failed to delete folder ${folder.title} for user ${from}`,
          );
        }

        return true;
      }),
    ),
  );
  if (folderDeleteResults.some((result) => !result)) {
    return false;
  }

  return true;
}

async function migrateGroupMemberships(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  from: string,
  to: string,
  deleteSingleUserGroups = false,
) {
  const [groups, ownOrgId] = await Promise.all([
    getUserGroups(from, API_KEY, ARCGIS_ORGANIZATION_ID),
    getOwnOrgId(API_KEY, ARCGIS_ORGANIZATION_ID),
  ]);

  // The lightweight group objects returned by getUserGroups don't include
  // orgId, so it has to be looked up per group via the group info endpoint.
  const groupOrgIds = await Promise.all(
    groups.map((group) =>
      getGroupOrgId(API_KEY, ARCGIS_ORGANIZATION_ID, group.id),
    ),
  );

  // Groups belonging to another organization cannot have their ownership,
  // membership, or name changed by this org's admins
  const foreignGroups = groups.filter(
    (_group, i) => groupOrgIds[i] !== ownOrgId,
  );
  for (const group of foreignGroups) {
    console.log(
      `    > Skipping group ${group.id} (${group.title}) because it belongs to a different organization`,
    );
  }
  const localGroups = groups.filter((_group, i) => groupOrgIds[i] === ownOrgId);

  const ownerGroups = localGroups.filter((group) => {
    return group.owner === from;
  });
  const adminGroups = localGroups.filter((group) => {
    return group.userMembership.memberType === "admin";
  });
  const memberGroups = localGroups.filter((group) => {
    return (
      group.userMembership.memberType === "member" ||
      // groups that were formerly owned by the user sometimes still show the "owner" member type
      group.userMembership.memberType === "owner"
    );
  });

  const deletedSingleUserGroups = new Set<string>();

  for (const group of ownerGroups) {
    const isSingleUserGroup = await getGroupMembership(
      API_KEY,
      ARCGIS_ORGANIZATION_ID,
      group.id,
    ).then((membership) => membership.total === 1);
    if (isSingleUserGroup && deleteSingleUserGroups) {
      try {
        const deleteResult = await deleteGroup(
          API_KEY,
          ARCGIS_ORGANIZATION_ID,
          group.id,
        );
        if (!deleteResult) {
          console.error(
            `Failed to delete single-user group ${group.id} (${group.title}) owned by user ${from}`,
          );
          return { success: false as const };
        }
        deletedSingleUserGroups.add(group.id);
        continue; // skip to the next group since this one was deleted
      } catch (error) {
        console.error(
          `Failed to delete single-user group ${group.id} (${group.title}) owned by user ${from}:`,
          error,
        );
      }
    }

    const result = await reassignGroup(
      API_KEY,
      ARCGIS_ORGANIZATION_ID,
      group.id,
      to,
      `${from}__${group.title || group.id}`,
    );
    if (!result) {
      console.error(
        `Failed to reassign group ${group.id} (${group.title}) to user ${to}`,
      );
      return { success: false as const };
    }
  }

  for (const group of adminGroups) {
    if (deletedSingleUserGroups.has(group.id)) {
      continue;
    }

    const result = await addUserToGroup(
      to,
      group.id,
      "admin",
      API_KEY,
      ARCGIS_ORGANIZATION_ID,
    );
    if (!result) {
      console.error(
        `Failed to add user ${to} as admin to group ${group.id} (${group.title})`,
      );
      return { success: false as const };
    }
  }

  for (const group of memberGroups) {
    if (deletedSingleUserGroups.has(group.id)) {
      continue;
    }

    const result = await addUserToGroup(
      to,
      group.id,
      "member",
      API_KEY,
      ARCGIS_ORGANIZATION_ID,
    );
    if (!result) {
      console.error(
        `Failed to add user ${to} as member to group ${group.id} (${group.title})`,
      );
      return { success: false as const };
    }
  }

  return { success: true as const, deletedGroupIds: deletedSingleUserGroups };
}

let _ownOrgIdPromise: Promise<string> | undefined;

/**
 * Gets the id of the organization identified by ARCGIS_ORGANIZATION_ID.
 * Since this id never changes, we reuse the same fetch promise for all calls.
 */
function getOwnOrgId(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
): Promise<string> {
  if (!_ownOrgIdPromise) {
    _ownOrgIdPromise = fetchOwnOrgId(API_KEY, ARCGIS_ORGANIZATION_ID);
  }
  return _ownOrgIdPromise;
}

async function fetchOwnOrgId(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
): Promise<string> {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/portals/self`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);

  return fetch(url.href, {
    method: "GET",
    headers: {
      Accept: "application/json",
      referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
    },
  })
    .then(async (response) => {
      if (!response.ok) {
        const text = await response.text();
        throw new Error(
          `Failed to get organization info: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error getting organization info: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("id" in json) ||
        typeof json.id !== "string"
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      return json.id;
    });
}

/**
 * Gets the id of the organization that owns a group. The group
 * objects returned by getUserGroups do not include orgId, which
 * is why we need to directly query the group info endpoint to get it.
 */
async function getGroupOrgId(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  groupId: string,
): Promise<string> {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/community/groups/${groupId}`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);

  return fetch(url.href, {
    method: "GET",
    headers: {
      Accept: "application/json",
      referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
    },
  })
    .then(async (response) => {
      if (!response.ok) {
        const text = await response.text();
        throw new Error(
          `Failed to get group ${groupId} info: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (typeof json !== "object" || json === null) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      if ("error" in json && json.error) {
        if (
          typeof json.error === "object" &&
          "code" in json.error &&
          json.error.code === 403
        ) {
          // The group belongs to another organization and it does not allow public access.
          return "unknown-foreign-org";
        }

        throw new Error(
          `Error getting group ${groupId} info: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("orgId" in json) ||
        typeof json.orgId !== "string"
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      return json.orgId;
    });
}

async function getUserGroups(
  username: string,
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
) {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/community/users/${username}`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);

  return fetch(url.href, {
    method: "GET",
    headers: {
      Accept: "application/json",
      referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
    },
  })
    .then(async (response) => {
      if (!response.ok) {
        const text = await response.text();
        throw new Error(
          `Failed to get user ${username}: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error getting user ${username}: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("groups" in json) ||
        !Array.isArray(json.groups) ||
        !json.groups.every(
          (
            group,
          ): group is {
            id: string;
            title: string;
            owner: string;
            userMembership: {
              username: string;
              memberType: "owner" | "admin" | "member";
            };
          } =>
            typeof group === "object" &&
            group !== null &&
            "id" in group &&
            typeof group.id === "string" &&
            "title" in group &&
            typeof group.title === "string" &&
            "owner" in group &&
            typeof group.owner === "string" &&
            "userMembership" in group &&
            typeof group.userMembership === "object" &&
            group.userMembership !== null &&
            "username" in group.userMembership &&
            typeof group.userMembership.username === "string" &&
            "memberType" in group.userMembership &&
            (group.userMembership.memberType === "owner" ||
              group.userMembership.memberType === "admin" ||
              group.userMembership.memberType === "member"),
        )
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      return json.groups;
    });
}

async function addUserToGroup(
  username: string,
  groupId: string,
  role: "admin" | "member",
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
) {
  const addUserToGroupUrl = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/community/groups/${groupId}/addUsers`,
  );
  addUserToGroupUrl.searchParams.append("f", "json");
  addUserToGroupUrl.searchParams.append("token", API_KEY);
  addUserToGroupUrl.searchParams.append("users", username);
  const step1 = await fetch(addUserToGroupUrl.href, {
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
          `Failed to add user ${username} to group ${groupId}: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error adding user ${username} to group ${groupId}: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("notAddedDetails" in json) ||
        !Array.isArray(json.notAddedDetails) ||
        json.notAddedDetails.filter(
          // COM_1209: Unable to add user to the group because they are already a member.
          (detail) => detail.error.messageCode !== "COM_1209",
        ).length > 0
      ) {
        throw new Error(
          `Failed to add user ${username} to group ${groupId}: ${JSON.stringify(json)}`,
        );
      }

      return true;
    })
    .catch((error) => {
      console.error(
        `Error adding user ${username} to group ${groupId}:`,
        error,
      );
      return false;
    });
  if (!step1) {
    return false;
  }

  // if the user needs to be an admin, we need to update their role in the group
  if (role !== "admin") {
    return true;
  }

  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/community/groups/${groupId}/updateUsers`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);
  url.searchParams.append("admins", username);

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
          `Failed to add user ${username} to group ${groupId}: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error adding user ${username} to group ${groupId}: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("results" in json) ||
        !Array.isArray(json.results) ||
        !json.results.every(
          (
            result,
          ): result is {
            success: boolean;
            username: string;
            error?: { code: number; messageCode: string; message: string };
          } =>
            typeof result === "object" &&
            result !== null &&
            "success" in result &&
            typeof result.success === "boolean" &&
            "username" in result &&
            typeof result.username === "string",
        )
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      const result = json.results.find(
        (result) => result.username === username,
      );
      if (!result) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      // require success OR error with messageCode COM_1096 (user is already an admin)
      if (!result.success && result.error?.messageCode !== "COM_1096") {
        throw new Error(
          `Failed to add user ${username} to group ${groupId}: ${JSON.stringify(json)}`,
        );
      }

      return true;
    });
}

async function reassignGroup(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  groupId: string,
  username: string,
  newName?: string,
) {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/community/groups/${groupId}/reassign`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);
  url.searchParams.append("targetUsername", username);

  if (newName) {
    renameGroup(API_KEY, ARCGIS_ORGANIZATION_ID, groupId, newName).catch(
      (error) => {
        console.error(
          `Failed to rename group ${groupId} to ${newName}:`,
          error,
        );
      },
    );
  }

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
          `Failed to reassign group ${groupId} to user ${username}: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error reassigning group ${groupId} to user ${username}: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("success" in json) ||
        typeof json.success !== "boolean"
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      return json.success;
    });
}

async function renameGroup(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  groupId: string,
  newTitle: string,
) {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/community/groups/${groupId}/update`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);
  url.searchParams.append("title", newTitle);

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
          `Failed to rename group ${groupId} to ${newTitle}: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error renaming group ${groupId} to ${newTitle}: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("success" in json) ||
        typeof json.success !== "boolean"
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      return json.success;
    });
}

async function getGroupMembership(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  groupId: string,
) {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/community/groups/${groupId}/userlist`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);

  return await fetch(url.href, {
    method: "GET",
    headers: {
      Accept: "application/json",
      referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
    },
  })
    .then(async (response) => {
      if (!response.ok) {
        const text = await response.text();
        throw new Error(
          `Failed to get group ${groupId} membership: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error getting group ${groupId} membership: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("total" in json) ||
        typeof json.total !== "number"
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      return json;
    });
}

async function deleteGroup(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  groupId: string,
) {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/community/groups/${groupId}/delete`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);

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
          `Failed to delete group ${groupId}: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error deleting group ${groupId}: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("success" in json) ||
        typeof json.success !== "boolean"
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      return json.success;
    });
}

async function reassignItems(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  from_username: string,
  to_username: string,
  itemIds: string[],
  folderName: string,
) {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/content/users/${from_username}/reassignItems `,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);
  url.searchParams.append("items", itemIds.join(","));
  url.searchParams.append("targetUsername", to_username);
  url.searchParams.append("targetFolderName", folderName);

  return fetch(url.href, {
    method: "POST",
    headers: {
      Accept: "application/json",
      referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
      "Cache-Control": "no-cache",
    },
  })
    .then(async (response) => {
      if (!response.ok) {
        const text = await response.text();

        throw new Error(
          `Failed to reassign items from user ${from_username} to user ${to_username}: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error reassigning items from user ${from_username} to user ${to_username}: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("results" in json) ||
        typeof json.results !== "object" ||
        !Array.isArray(json.results) ||
        !json.results.every(
          (
            result,
          ): result is {
            itemId: string;
            success: boolean;
            error?: { code: number; messageCode: string; message: string };
          } =>
            typeof result === "object" &&
            result !== null &&
            "itemId" in result &&
            typeof result.itemId === "string" &&
            "success" in result &&
            typeof result.success === "boolean",
        )
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      // ArcGIS Online frustratingly returns an error message about items not existing
      // or being inaccessible. There appears to be some sort of race condition on
      // the server that causes it to evaluate whether the item exists AFTER it is
      // already transfered.
      // Every time I see this error, the item had actually transferred successfully.
      // - Jack Buehner 2026-07-06
      const failedItems = json.results.filter(
        (result) =>
          !result.success &&
          result.error?.message !== "Item does not exist or is inaccessible",
      );
      if (failedItems.length > 0) {
        throw new Error(
          `Failed to reassign items from user ${from_username} to user ${to_username}: ${JSON.stringify(
            failedItems,
          )}`,
        );
      }

      return true;
    });
}

/**
 * Gets the ids of every group an item is shared with (admin, member, and
 * other groups combined).
 */
async function getItemGroups(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  itemId: string,
): Promise<string[]> {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/content/items/${itemId}/groups`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);

  return fetch(url.href, {
    method: "GET",
    headers: {
      Accept: "application/json",
      referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
    },
  })
    .then(async (response) => {
      if (!response.ok) {
        const text = await response.text();
        throw new Error(
          `Failed to get groups for item ${itemId}: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error getting groups for item ${itemId}: ${JSON.stringify(json.error)}`,
        );
      }

      const isGroupArray = (value: unknown): value is { id: string }[] =>
        Array.isArray(value) &&
        value.every(
          (group): group is { id: string } =>
            typeof group === "object" &&
            group !== null &&
            "id" in group &&
            typeof group.id === "string",
        );

      if (
        typeof json !== "object" ||
        json === null ||
        !("admin" in json) ||
        !("member" in json) ||
        !("other" in json) ||
        !isGroupArray(json.admin) ||
        !isGroupArray(json.member) ||
        !isGroupArray(json.other)
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      const groupIds = new Set<string>();
      for (const group of [...json.admin, ...json.member, ...json.other]) {
        groupIds.add(group.id);
      }
      return Array.from(groupIds);
    });
}

/**
 * Unshares an item (owned by `username`) from the given groups.
 */
async function unshareItemFromGroups(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  username: string,
  itemId: string,
  groupIds: string[],
): Promise<boolean> {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/content/users/${username}/items/${itemId}/unshare`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);
  url.searchParams.append("groups", groupIds.join(","));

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
          `Failed to unshare item ${itemId} from groups: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error unsharing item ${itemId} from groups: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("notUnsharedFrom" in json) ||
        !Array.isArray(json.notUnsharedFrom)
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      return json.notUnsharedFrom.length === 0;
    });
}

/**
 * Shares an item (owned by `username`) with the given groups. Uses
 * `confirmItemControl` since group admins gain update capability over items
 * shared with a group that has the "shared update" setting enabled.
 */
async function shareItemWithGroups(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  username: string,
  itemId: string,
  groupIds: string[],
): Promise<boolean> {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/content/users/${username}/items/${itemId}/share`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);
  url.searchParams.append("groups", groupIds.join(","));
  url.searchParams.append("confirmItemControl", "true");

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
          `Failed to share item ${itemId} with groups: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json === "object" &&
        json !== null &&
        "error" in json &&
        json.error
      ) {
        throw new Error(
          `Error sharing item ${itemId} with groups: ${JSON.stringify(json.error)}`,
        );
      }

      if (
        typeof json !== "object" ||
        json === null ||
        !("notSharedWith" in json) ||
        !Array.isArray(json.notSharedWith)
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      return json.notSharedWith.length === 0;
    });
}

async function getUserContent(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  username: string,
  folderId?: string | undefined, // undefined means root folder
) {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/content/users/${username}${folderId ? `/${folderId}` : ""}`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);

  return fetch(url.href, {
    method: "GET",
    headers: {
      Accept: "application/json",
      referer: `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com`,
    },
  })
    .then(async (response) => {
      if (!response.ok) {
        const text = await response.text();
        throw new Error(
          `Failed to get user ${username} content: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (typeof json !== "object" || json === null) {
        throw new Error(
          `Invalid response from ArcGIS Online: ${JSON.stringify(json)}`,
        );
      }

      if (!("items" in json) || !Array.isArray(json.items)) {
        throw new Error(
          `Invalid response from ArcGIS Online: No items array: ${JSON.stringify(json)}`,
        );
      }

      // validate folders array structure
      if (
        // folders is only present in the root folder since folders are not nested in ArcGIS Online and Portal for ArcGIS
        "folders" in json &&
        (!Array.isArray(json.folders) ||
          !json.folders.every(
            (folder): folder is { id: string; title: string } =>
              typeof folder === "object" &&
              folder !== null &&
              "id" in folder &&
              typeof folder.id === "string" &&
              "title" in folder &&
              typeof folder.title === "string",
          ))
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: Invalid folders array structure: ${JSON.stringify(json)}`,
        );
      }

      // validate items array structure
      if (
        !json.items.every(
          (item): item is { id: string; [key: string]: unknown } =>
            typeof item === "object" &&
            item !== null &&
            "id" in item &&
            typeof item.id === "string",
        )
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: Invalid items array structure: ${JSON.stringify(json)}`,
        );
      }

      return {
        items: json.items,
        folders: ("folders" in json ? json.folders : []) as {
          id: string;
          title: string;
        }[],
      };
    });
}

/**
 * Deletes a folder and all of its contents.
 */
async function deleteUserFolder(
  API_KEY: string,
  ARCGIS_ORGANIZATION_ID: string,
  username: string,
  folderId: string,
) {
  const url = new URL(
    `https://${ARCGIS_ORGANIZATION_ID}.maps.arcgis.com/sharing/rest/content/users/${username}/${folderId}/delete`,
  );
  url.searchParams.append("f", "json");
  url.searchParams.append("token", API_KEY);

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
          `Failed to delete folder ${folderId}: ${response.status} ${response.statusText} - ${text}`,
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
    .then((json: unknown) => {
      if (
        typeof json !== "object" ||
        json === null ||
        !("success" in json) ||
        typeof json.success !== "boolean"
      ) {
        throw new Error(
          `Invalid response from ArcGIS Online: No success property: ${JSON.stringify(json)}`,
        );
      }

      return json.success;
    });
}
