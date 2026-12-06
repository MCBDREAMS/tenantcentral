// Cross-tenant workload implementations for the migration engine.
// Every workload uses Microsoft Graph as the transport:
//   identity  -> Graph users / groups
//   mailbox   -> Graph mailboxSettings, messageRules, mailFolders, messages (+attachments)
//   sharepoint-> Graph sites, lists/columns, drives (document libraries), permissions
//   teams     -> Graph teams, channels, members
// Version history and full mailbox fidelity beyond the Graph limits are reported as
// assessment findings (SharePoint Migration API / Exchange cross-tenant move).

import {
  graphGet,
  graphGetAll,
  graphGetBytes,
  graphPost,
  graphPatch,
  graphPut,
} from "./graphClient.ts";
import {
  enc,
  encodePath,
  findTargetUser,
  generateTempPassword,
  localPart,
  pushLog,
  rewriteUpn,
} from "./migrationCommon.ts";

const MAX_FOLDERS_PER_RUN = 6;
const MAX_MESSAGES_PER_FOLDER = 40;
const MAX_ATTACHMENTS_PER_MESSAGE = 5;
const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const MAX_FILES_PER_RUN = 40;
const MAX_BYTES_PER_RUN = 60 * 1024 * 1024;
const MAX_LISTS = 25;
const MAX_PERMISSIONS = 15;
const MAX_GROUP_MEMBERS = 200;

const SYSTEM_COLUMNS = new Set([
  "ContentType", "Attachments", "Edit", "LinkTitle", "LinkTitleNoMenu", "DocIcon",
  "ItemChildCount", "FolderChildCount", "_ComplianceFlags", "_ComplianceTag",
  "_ComplianceTagWrittenTime", "_ComplianceTagUserId", "_CommentCount", "_LikeCount",
  "_DisplayName", "_UIVersionString", "AppAuthor", "AppEditor", "Title",
]);

function slugify(value) {
  const slug = String(value || "site")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "site";
}

// ───────────────────────────── discovery ─────────────────────────────

export async function discoverUsers(token) {
  const users = await graphGetAll(
    token,
    "https://graph.microsoft.com/v1.0/users?$select=id,displayName,userPrincipalName,mail,jobTitle,department,accountEnabled,userType,onPremisesImmutableId&$top=999",
  );
  return users
    .filter((u) => u.userType !== "Guest")
    .map((u) => ({
      source_id: u.id,
      name: u.displayName || u.userPrincipalName,
      identifier: u.userPrincipalName || u.mail || "",
      detail: [
        u.userType === "Guest" ? "Guest" : "Member",
        u.accountEnabled ? "enabled" : "disabled",
        u.jobTitle || u.department || null,
        u.onPremisesImmutableId ? "hybrid (immutable id)" : null,
      ].filter(Boolean).join(" · "),
    }));
}

export async function discoverGroups(token) {
  const groups = await graphGetAll(
    token,
    "https://graph.microsoft.com/v1.0/groups?$select=id,displayName,description,mailEnabled,securityEnabled,groupTypes,mailNickname,visibility&$top=999",
  );
  return groups.map((g) => {
    const unified = (g.groupTypes || []).includes("Unified");
    return {
      source_id: g.id,
      name: g.displayName || g.mailNickname,
      identifier: g.mail || g.mailNickname || g.id,
      detail: [
        unified ? "Microsoft 365 group" : g.securityEnabled ? "Security group" : "Distribution group",
        g.mailEnabled ? "mail-enabled" : "no mail",
        unified ? g.visibility || "private" : null,
      ].filter(Boolean).join(" · "),
    };
  });
}

export async function discoverMailboxes(token) {
  const users = await graphGetAll(
    token,
    "https://graph.microsoft.com/v1.0/users?$select=id,displayName,mail,userPrincipalName,accountEnabled,assignedLicenses,jobTitle,department&$top=999",
  );
  return users
    .filter((u) => u.mail)
    .map((u) => ({
      source_id: u.id,
      name: u.displayName || u.mail,
      identifier: u.mail,
      detail: [
        (u.assignedLicenses || []).length > 0 ? "licensed" : "no licence",
        u.accountEnabled ? "enabled" : "disabled",
        u.department || null,
      ].filter(Boolean).join(" · "),
    }));
}

export async function discoverSites(token) {
  let sites = [];
  try {
    sites = await graphGetAll(
      token,
      "https://graph.microsoft.com/v1.0/sites/root/sites?$select=id,displayName,webUrl,description,createdDateTime,lastModifiedDateTime&$top=999",
    );
  } catch {
    sites = [];
  }
  try {
    const root = await graphGet(
      token,
      "/sites/root?$select=id,displayName,webUrl,description,createdDateTime,lastModifiedDateTime",
    );
    if (root?.id && !sites.find((s) => s.id === root.id)) sites.unshift(root);
  } catch {
    // root site not readable — the collection above is still usable
  }

  let teamNicknames = new Set();
  try {
    const teams = await graphGetAll(
      token,
      "https://graph.microsoft.com/v1.0/groups?$filter=resourceProvisioningOptions/Any(x:x eq 'Team')&$select=id,displayName,mailNickname&$top=999",
    );
    teamNicknames = new Set(teams.map((t) => String(t.mailNickname || "").toLowerCase()));
  } catch {
    teamNicknames = new Set();
  }

  return sites
    .filter((s) => !String(s.webUrl || "").toLowerCase().includes("-my.sharepoint.com"))
    .map((s) => {
      const path = String(s.webUrl || "").split("/sites/")[1] || "";
      const isTeam = teamNicknames.has(path.toLowerCase());
      return {
        source_id: s.id,
        name: s.displayName || s.webUrl,
        identifier: s.webUrl,
        detail: [
          isTeam ? "Teams-backed site" : "SharePoint site",
          s.createdDateTime ? `created ${new Date(s.createdDateTime).toLocaleDateString()}` : null,
        ].filter(Boolean).join(" · "),
        teams_backed: isTeam,
      };
    });
}

export async function discoverTeams(token) {
  const teams = await graphGetAll(
    token,
    "https://graph.microsoft.com/v1.0/groups?$filter=resourceProvisioningOptions/Any(x:x eq 'Team')&$select=id,displayName,description,visibility,mailNickname,createdDateTime&$top=999",
  );
  return teams.map((t) => ({
    source_id: t.id,
    name: t.displayName,
    identifier: t.mailNickname || t.id,
    detail: [t.visibility || "private", "Microsoft Teams", t.createdDateTime ? new Date(t.createdDateTime).toLocaleDateString() : null]
      .filter(Boolean).join(" · "),
  }));
}

// ───────────────────────────── identity ─────────────────────────────

export async function migrateUser({ srcToken, tgtToken, sourceId, domain }) {
  const log = [];
  const user = await graphGet(
    srcToken,
    `/users/${enc(sourceId)}?$select=id,displayName,userPrincipalName,mail,givenName,surname,jobTitle,department,officeLocation,mobilePhone,businessPhones,accountEnabled,onPremisesImmutableId,usageLocation`,
  );

  const upn = rewriteUpn(user.userPrincipalName || user.mail, domain);
  const existing = await findTargetUser(tgtToken, upn, user.mail);
  if (existing) {
    pushLog(log, { step: "lookup", result: "already exists in target", target: existing.userPrincipalName });
    return {
      status: "skipped",
      phase: "already present",
      target_id: existing.id,
      items_total: 1,
      items_migrated: 0,
      log,
    };
  }

  const password = generateTempPassword();
  const body = {
    accountEnabled: user.accountEnabled !== false,
    displayName: user.displayName || upn,
    mailNickname: localPart(upn),
    userPrincipalName: upn,
    passwordProfile: { forceChangePasswordNextSignIn: true, password },
    usageLocation: user.usageLocation || "US",
  };
  if (user.givenName) body.givenName = user.givenName;
  if (user.surname) body.surname = user.surname;
  if (user.jobTitle) body.jobTitle = user.jobTitle;
  if (user.department) body.department = user.department;
  if (user.officeLocation) body.officeLocation = user.officeLocation;
  if (user.mobilePhone) body.mobilePhone = user.mobilePhone;
  if ((user.businessPhones || []).length) body.businessPhones = user.businessPhones;

  const created = await graphPost(tgtToken, "/users", body);
  pushLog(log, { step: "create", result: "created", upn, temp_password: password });

  if (user.onPremisesImmutableId && created?.id) {
    try {
      await graphPatch(tgtToken, `/users/${enc(created.id)}`, {
        onPremisesImmutableId: user.onPremisesImmutableId,
      });
      pushLog(log, { step: "hybrid", result: "immutable id mapped (identity continuity preserved)" });
    } catch (e) {
      pushLog(log, { step: "hybrid", result: "immutable id could not be set", error: e.message });
    }
  }

  return {
    status: "completed",
    phase: "user created",
    target_id: created?.id,
    items_total: 1,
    items_migrated: 1,
    log,
  };
}

export async function migrateGroup({ srcToken, tgtToken, sourceId, domain }) {
  const log = [];
  const group = await graphGet(
    srcToken,
    `/groups/${enc(sourceId)}?$select=id,displayName,description,mailEnabled,securityEnabled,groupTypes,mailNickname,visibility`,
  );
  const unified = (group.groupTypes || []).includes("Unified");

  const body = {
    displayName: group.displayName,
    description: group.description || "",
    mailEnabled: !!group.mailEnabled,
    securityEnabled: group.securityEnabled !== false,
    mailNickname: localPart(group.mailNickname || slugify(group.displayName)),
  };
  if (unified) {
    body.groupTypes = ["Unified"];
    body.visibility = group.visibility || "Private";
  }

  let created = null;
  try {
    created = await graphPost(tgtToken, "/groups", body);
    pushLog(log, { step: "create", result: unified ? "Microsoft 365 group created" : "security group created" });
  } catch (e) {
    const found = await graphGet(
      tgtToken,
      `/groups?$filter=displayName eq '${String(group.displayName || "").replace(/'/g, "''")}'&$select=id,displayName`,
    ).catch(() => ({ value: [] }));
    created = (found.value || [])[0] || null;
    if (!created) throw e;
    pushLog(log, { step: "create", result: "group already existed in target", target: created.id });
  }

  let members = [];
  try {
    members = await graphGetAll(
      srcToken,
      `https://graph.microsoft.com/v1.0/groups/${enc(sourceId)}/members?$select=id,userPrincipalName,mail&$top=999`,
    );
  } catch (e) {
    pushLog(log, { step: "members", result: "could not read source members", error: e.message });
  }

  let added = 0;
  let failed = 0;
  for (const member of members.slice(0, MAX_GROUP_MEMBERS)) {
    if (!member.userPrincipalName && !member.mail) continue;
    const targetUser = await findTargetUser(
      tgtToken,
      rewriteUpn(member.userPrincipalName, domain),
      member.mail,
    );
    if (!targetUser) {
      failed++;
      continue;
    }
    try {
      await graphPost(tgtToken, `/groups/${enc(created.id)}/members/$ref`, {
        "@odata.id": `https://graph.microsoft.com/v1.0/directoryObjects/${targetUser.id}`,
      });
      added++;
    } catch {
      failed++;
    }
  }
  pushLog(log, { step: "members", result: `${added} member(s) mapped into target`, failed });

  return {
    status: "completed",
    phase: "group created",
    target_id: created?.id,
    items_total: members.length,
    items_migrated: added,
    items_failed: failed,
    log,
  };
}

// ───────────────────────────── mailbox ─────────────────────────────

function attachmentPayload(attachment) {
  return {
    "@odata.type": "#microsoft.graph.fileAttachment",
    name: attachment.name,
    contentType: attachment.contentType || "application/octet-stream",
    contentBytes: attachment.contentBytes,
  };
}

async function readAttachments(srcToken, sourceId, messageId) {
  try {
    const data = await graphGet(
      srcToken,
      `/users/${enc(sourceId)}/messages/${enc(messageId)}/attachments?$select=id,name,contentType,size,contentBytes`,
    );
    return (data.value || [])
      .filter((a) => a.contentBytes && (a.size || 0) <= MAX_ATTACHMENT_BYTES)
      .slice(0, MAX_ATTACHMENTS_PER_MESSAGE)
      .map(attachmentPayload);
  } catch {
    return [];
  }
}

export async function migrateMailbox({ srcToken, tgtToken, sourceId, domain, incrementalFrom }) {
  const log = [];
  const source = await graphGet(
    srcToken,
    `/users/${enc(sourceId)}?$select=id,displayName,userPrincipalName,mail`,
  );
  const targetUser = await findTargetUser(
    tgtToken,
    rewriteUpn(source.userPrincipalName || source.mail, domain),
    source.mail,
  );
  if (!targetUser) {
    return {
      status: "failed",
      phase: "target mailbox missing",
      error: "No matching mailbox in the target tenant. Migrate the Azure AD user first, then re-run.",
      log,
    };
  }

  // 1. mailbox settings (time zone, language, automatic replies)
  try {
    const settings = await graphGet(srcToken, `/users/${enc(sourceId)}/mailboxSettings`);
    const patch = {};
    if (settings.timeZone) patch.timeZone = settings.timeZone;
    if (settings.language?.locale) patch.language = { locale: settings.language.locale };
    if (settings.automaticRepliesSetting) patch.automaticRepliesSetting = settings.automaticRepliesSetting;
    if (Object.keys(patch).length) {
      await graphPatch(tgtToken, `/users/${enc(targetUser.id)}/mailboxSettings`, patch);
      pushLog(log, { step: "settings", result: "mailbox settings copied" });
    }
  } catch (e) {
    pushLog(log, { step: "settings", result: "settings not copied", error: e.message });
  }

  // 2. inbox rules
  let rulesCopied = 0;
  try {
    const rules = await graphGet(srcToken, `/users/${enc(sourceId)}/mailFolders/inbox/messageRules`);
    for (const rule of (rules.value || []).slice(0, 25)) {
      const payload = { ...rule };
      delete payload.id;
      try {
        await graphPost(tgtToken, `/users/${enc(targetUser.id)}/mailFolders/inbox/messageRules`, payload);
        rulesCopied++;
      } catch {
        // a rule referencing a missing folder/contact is skipped, not fatal
      }
    }
    pushLog(log, { step: "rules", result: `${rulesCopied} inbox rule(s) recreated` });
  } catch (e) {
    pushLog(log, { step: "rules", result: "rules not readable", error: e.message });
  }

  // 3. folders + messages (incremental when a cursor date is supplied)
  const sourceFolders = await graphGet(srcToken, `/users/${enc(sourceId)}/mailFolders?$top=100`);
  const targetFolders = await graphGet(tgtToken, `/users/${enc(targetUser.id)}/mailFolders?$top=100`);
  const targetByName = new Map((targetFolders.value || []).map((f) => [f.displayName, f]));

  const folders = (sourceFolders.value || []).slice(0, MAX_FOLDERS_PER_RUN);
  let migrated = 0;
  let failed = 0;
  let foldersDone = 0;

  for (const folder of folders) {
    let targetFolder = targetByName.get(folder.displayName);
    if (!targetFolder) {
      try {
        targetFolder = await graphPost(tgtToken, `/users/${enc(targetUser.id)}/mailFolders`, {
          displayName: folder.displayName,
        });
        targetByName.set(folder.displayName, targetFolder);
      } catch (e) {
        failed++;
        pushLog(log, { step: "folder", folder: folder.displayName, result: "could not create", error: e.message });
        continue;
      }
    }
    foldersDone++;

    const filter = incrementalFrom
      ? `&$filter=${encodeURIComponent(`receivedDateTime ge ${incrementalFrom}`)}`
      : "";
    let messages = [];
    try {
      const data = await graphGet(
        srcToken,
        `/users/${enc(sourceId)}/mailFolders/${enc(folder.id)}/messages?$select=id,subject,body,from,toRecipients,ccRecipients,receivedDateTime,isRead,importance,categories,hasAttachments&$top=${MAX_MESSAGES_PER_FOLDER}${filter}`,
      );
      messages = data.value || [];
    } catch (e) {
      pushLog(log, { step: "messages", folder: folder.displayName, result: "read failed", error: e.message });
      continue;
    }

    let folderMigrated = 0;
    for (const message of messages) {
      try {
        const payload = {
          subject: message.subject || "(no subject)",
          body: message.body,
          from: message.from,
          toRecipients: message.toRecipients || [],
          ccRecipients: message.ccRecipients || [],
          receivedDateTime: message.receivedDateTime,
          isRead: message.isRead,
          importance: message.importance,
          categories: message.categories || [],
        };
        if (message.hasAttachments) {
          const attachments = await readAttachments(srcToken, sourceId, message.id);
          if (attachments.length) payload.attachments = attachments;
        }
        await graphPost(
          tgtToken,
          `/users/${enc(targetUser.id)}/mailFolders/${enc(targetFolder.id)}/messages`,
          payload,
        );
        migrated++;
        folderMigrated++;
      } catch {
        failed++;
      }
    }
    pushLog(log, { step: "messages", folder: folder.displayName, result: `${folderMigrated} of ${messages.length} copied` });
  }

  return {
    status: failed > 0 && migrated === 0 ? "needs_review" : "completed",
    phase: `${migrated} message(s) copied`,
    target_id: targetUser.id,
    items_total: migrated + failed,
    items_migrated: migrated,
    items_failed: failed,
    checkpoint: { folders_processed: foldersDone, last_message_at: new Date().toISOString() },
    log,
  };
}

// ───────────────────────────── SharePoint ─────────────────────────────

function columnPayload(column) {
  if (column.text) return { name: column.name, text: { allowMultipleLines: false } };
  if (column.number) return { name: column.name, number: {} };
  if (column.dateTime) return { name: column.name, dateTime: { format: column.dateTime.format || "dateTime" } };
  if (column.boolean) return { name: column.name, boolean: {} };
  if (column.choice) {
    return {
      name: column.name,
      choice: { choices: column.choice.choices || [], allowTextEntry: !!column.choice.allowTextEntry },
    };
  }
  return null;
}

async function ensureTargetSite({ srcToken, tgtToken, sourceId }) {
  const source = await graphGet(srcToken, `/sites/${enc(sourceId)}?$select=id,displayName,webUrl,description`);
  const root = await graphGet(tgtToken, "/sites/root?$select=id,webUrl");
  const host = new URL(root.webUrl).hostname;
  const slug = slugify((source.displayName || "site").replace(/\s+/g, "-"));

  let site = null;
  try {
    site = await graphGet(tgtToken, `/sites/${enc(host)}:/sites/${enc(slug)}?$select=id,displayName,webUrl`);
  } catch {
    site = null;
  }

  if (!site?.id) {
    await graphPost(tgtToken, `/sites/${enc(host)}:/sites/${enc(slug)}`, {
      displayName: source.displayName || slug,
      description: source.description || "",
      siteCollection: { hostname: host },
    });
    for (let attempt = 0; attempt < 6 && !site?.id; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      site = await graphGet(
        tgtToken,
        `/sites/${enc(host)}:/sites/${enc(slug)}?$select=id,displayName,webUrl`,
      ).catch(() => null);
    }
  }

  return { source, site, host, slug };
}

async function copyLists({ srcToken, tgtToken, sourceId, targetSiteId, log }) {
  let listsCopied = 0;
  let columnsCopied = 0;
  let itemsFailed = 0;

  const sourceLists = await graphGet(
    srcToken,
    `/sites/${enc(sourceId)}/lists?$select=id,name,displayName,description,list&$top=100`,
  ).catch(() => ({ value: [] }));

  const targetLists = await graphGet(
    tgtToken,
    `/sites/${enc(targetSiteId)}/lists?$select=id,name,displayName,list&$top=100`,
  ).catch(() => ({ value: [] }));
  const targetByName = new Map((targetLists.value || []).map((l) => [l.displayName, l]));

  const lists = (sourceLists.value || [])
    .filter((l) => l.list?.template !== "documentLibrary")
    .slice(0, MAX_LISTS);

  for (const list of lists) {
    let targetList = targetByName.get(list.displayName);
    if (!targetList) {
      try {
        targetList = await graphPost(tgtToken, `/sites/${enc(targetSiteId)}/lists`, {
          displayName: list.displayName,
          description: list.description || "",
          list: { template: "genericList" },
        });
        targetByName.set(list.displayName, targetList);
        listsCopied++;
      } catch (e) {
        itemsFailed++;
        pushLog(log, { step: "list", list: list.displayName, result: "could not create", error: e.message });
        continue;
      }
    }

    // metadata (columns)
    try {
      const columns = await graphGet(
        srcToken,
        `/sites/${enc(sourceId)}/lists/${enc(list.id)}/columns?$top=100`,
      );
      for (const column of (columns.value || []).slice(0, 40)) {
        if (column.readOnly || column.hidden || SYSTEM_COLUMNS.has(column.name)) continue;
        if (String(column.name).startsWith("_")) continue;
        const payload = columnPayload(column);
        if (!payload) continue;
        try {
          await graphPost(tgtToken, `/sites/${enc(targetSiteId)}/lists/${enc(targetList.id)}/columns`, payload);
          columnsCopied++;
        } catch {
          // an incompatible column type is skipped; the rest of the list still migrates
        }
      }
    } catch (e) {
      pushLog(log, { step: "metadata", list: list.displayName, result: "columns not read", error: e.message });
    }
  }

  pushLog(log, {
    step: "lists",
    result: `${listsCopied} list(s) created, ${columnsCopied} metadata column(s) recreated`,
    failed: itemsFailed,
  });
  return { listsCopied, columnsCopied, itemsFailed };
}

async function copyDrive({ srcToken, tgtToken, sourceId, targetSiteId, log }) {
  let filesCopied = 0;
  let foldersCreated = 0;
  let failed = 0;
  let bytes = 0;

  const childrenUrl = (siteId, path) =>
    path
      ? `/sites/${enc(siteId)}/drive/root:${encodePath(path)}:/children`
      : `/sites/${enc(siteId)}/drive/root/children`;

  const contentUrl = (siteId, path) => `/sites/${enc(siteId)}/drive/root:${encodePath(path)}:/content`;

  async function walk(path, depth) {
    if (depth > 6 || filesCopied >= MAX_FILES_PER_RUN || bytes >= MAX_BYTES_PER_RUN) return;
    let children = [];
    try {
      const data = await graphGet(
        srcToken,
        `${childrenUrl(sourceId, path)}?$select=id,name,folder,file,size&$top=100`,
      );
      children = data.value || [];
    } catch (e) {
      failed++;
      pushLog(log, { step: "library", folder: path || "root", result: "could not list", error: e.message });
      return;
    }

    for (const child of children) {
      if (filesCopied >= MAX_FILES_PER_RUN || bytes >= MAX_BYTES_PER_RUN) return;
      const childPath = path ? `${path}/${child.name}` : child.name;
      if (child.folder) {
        try {
          await graphPost(tgtToken, childrenUrl(targetSiteId, path), {
            name: child.name,
            folder: {},
            "@microsoft.graph.conflictBehavior": "replace",
          });
          foldersCreated++;
        } catch {
          // folder already present in the target — continue into it
        }
        await walk(childPath, depth + 1);
        continue;
      }
      if (!child.file) continue;
      try {
        const buffer = await graphGetBytes(srcToken, contentUrl(sourceId, childPath));
        await graphPut(
          tgtToken,
          contentUrl(targetSiteId, childPath),
          buffer,
          child.file?.mimeType || "application/octet-stream",
        );
        filesCopied++;
        bytes += buffer.byteLength || 0;
      } catch (e) {
        failed++;
        pushLog(log, { step: "file", file: childPath, result: "copy failed", error: e.message });
      }
    }
  }

  await walk("", 0);
  pushLog(log, {
    step: "documents",
    result: `${filesCopied} file(s) and ${foldersCreated} folder(s) copied (${Math.round(bytes / 1024 / 1024)} MB)`,
    failed,
  });
  return { filesCopied, foldersCreated, failed, bytes };
}

async function copyPermissions({ srcToken, tgtToken, sourceId, targetSiteId, log }) {
  let copied = 0;
  let skipped = 0;
  try {
    const data = await graphGet(srcToken, `/sites/${enc(sourceId)}/permissions`);
    for (const permission of (data.value || []).slice(0, MAX_PERMISSIONS)) {
      const email =
        permission.grantedToV2?.user?.email ||
        permission.grantedTo?.user?.email ||
        permission.grantedToIdentitiesV2?.[0]?.user?.email;
      if (!email || !(permission.roles || []).length) {
        skipped++;
        continue;
      }
      const targetUser = await findTargetUser(tgtToken, email, email);
      if (!targetUser) {
        skipped++;
        continue;
      }
      try {
        await graphPost(tgtToken, `/sites/${enc(targetSiteId)}/permissions`, {
          roles: permission.roles,
          grantedToIdentities: [{ user: { id: targetUser.id } }],
        });
        copied++;
      } catch {
        skipped++;
      }
    }
  } catch (e) {
    pushLog(log, { step: "permissions", result: "permissions not readable", error: e.message });
  }
  pushLog(log, { step: "permissions", result: `${copied} grant(s) recreated, ${skipped} skipped (identity mapping)` });
  return { copied, skipped };
}

export async function migrateSite({ srcToken, tgtToken, sourceId }) {
  const log = [];
  const { source, site, host } = await ensureTargetSite({ srcToken, tgtToken, sourceId });

  if (!site?.id) {
    pushLog(log, {
      step: "site",
      result: "site provisioning is still running in the target tenant",
      host,
    });
    return {
      status: "needs_review",
      phase: "site provisioning pending",
      error: `SharePoint is still creating the site on ${host}. Re-run the task in a few minutes to continue with libraries, lists and permissions.`,
      log,
    };
  }
  pushLog(log, { step: "site", result: "target site ready", webUrl: site.webUrl });

  const lists = await copyLists({ srcToken, tgtToken, sourceId, targetSiteId: site.id, log });
  const drive = await copyDrive({ srcToken, tgtToken, sourceId, targetSiteId: site.id, log });
  const permissions = await copyPermissions({ srcToken, tgtToken, sourceId, targetSiteId: site.id, log });

  pushLog(log, {
    step: "version history",
    result:
      "Version history is preserved by the SharePoint Migration API (SPO) only; Graph copies the current version of each file.",
  });

  return {
    status: "completed",
    phase: "site migrated",
    target_id: site.id,
    items_total: lists.listsCopied + drive.filesCopied + permissions.copied + lists.itemsFailed + drive.failed,
    items_migrated: lists.listsCopied + drive.filesCopied + permissions.copied,
    items_failed: lists.itemsFailed + drive.failed,
    bytes_total: drive.bytes,
    bytes_migrated: drive.bytes,
    checkpoint: { site_web_url: site.webUrl, lists: lists.listsCopied, files: drive.filesCopied },
    log,
  };
}

// ───────────────────────────── Teams ─────────────────────────────

export async function migrateTeam({ srcToken, tgtToken, sourceId, domain }) {
  const log = [];
  const group = await graphGet(
    srcToken,
    `/groups/${enc(sourceId)}?$select=id,displayName,description,visibility,mailNickname`,
  );

  let team = null;
  try {
    team = await graphPost(tgtToken, "/teams", {
      template: "standard",
      displayName: group.displayName,
      description: group.description || "",
      visibility: group.visibility || "private",
    });
    pushLog(log, { step: "team", result: "team creation started in target" });
  } catch (e) {
    pushLog(log, { step: "team", result: "team creation failed", error: e.message });
    return { status: "failed", phase: "team creation failed", error: e.message, log };
  }

  let teamId = team?.id;
  for (let attempt = 0; attempt < 8 && teamId; attempt++) {
    const ready = await graphGet(tgtToken, `/teams/${enc(teamId)}?$select=id`).catch(() => null);
    if (ready?.id) break;
    await new Promise((resolve) => setTimeout(resolve, 4000));
  }
  if (!teamId) {
    return {
      status: "needs_review",
      phase: "team provisioning pending",
      error: "Microsoft Teams is still provisioning the new team. Re-run the task to continue with channels and members.",
      log,
    };
  }

  let channelsCreated = 0;
  let channelFailures = 0;
  try {
    const channels = await graphGet(
      srcToken,
      `/teams/${enc(sourceId)}/channels?$select=id,displayName,description,membershipType`,
    );
    for (const channel of (channels.value || []).filter((c) => c.membershipType !== "private").slice(0, 25)) {
      try {
        await graphPost(tgtToken, `/teams/${enc(teamId)}/channels`, {
          displayName: channel.displayName,
          description: channel.description || "",
          membershipType: "standard",
        });
        channelsCreated++;
      } catch {
        channelFailures++;
      }
    }
  } catch (e) {
    pushLog(log, { step: "channels", result: "channels not readable", error: e.message });
  }
  pushLog(log, { step: "channels", result: `${channelsCreated} channel(s) created`, failed: channelFailures });

  let membersAdded = 0;
  try {
    const members = await graphGetAll(
      srcToken,
      `https://graph.microsoft.com/v1.0/groups/${enc(sourceId)}/members?$select=id,userPrincipalName,mail&$top=999`,
    );
    for (const member of members.slice(0, MAX_GROUP_MEMBERS)) {
      if (!member.userPrincipalName && !member.mail) continue;
      const targetUser = await findTargetUser(tgtToken, rewriteUpn(member.userPrincipalName, domain), member.mail);
      if (!targetUser) continue;
      try {
        await graphPost(tgtToken, `/groups/${enc(teamId)}/members/$ref`, {
          "@odata.id": `https://graph.microsoft.com/v1.0/directoryObjects/${targetUser.id}`,
        });
        membersAdded++;
      } catch {
        // already a member, or guest not present in target
      }
    }
  } catch (e) {
    pushLog(log, { step: "members", result: "members not readable", error: e.message });
  }
  pushLog(log, { step: "members", result: `${membersAdded} member(s) added to the target team` });
  pushLog(log, {
    step: "messages",
    result:
      "Channel message history requires the Teams Export API with Teamwork.Migrate.All — see the assessment findings.",
  });

  return {
    status: "completed",
    phase: "team migrated",
    target_id: teamId,
    items_total: channelsCreated + channelFailures + membersAdded,
    items_migrated: channelsCreated + membersAdded,
    items_failed: channelFailures,
    log,
  };
}

// ───────────────────────────── assessment ─────────────────────────────

const PROBES = {
  aad_user: async (token, side) => {
    const data = await graphGet(token, "/users?$top=1&$select=id,userPrincipalName");
    return { detail: `${(data.value || []).length ? "readable" : "empty"} on ${side}` };
  },
  aad_group: async (token, side) => {
    const data = await graphGet(token, "/groups?$top=1&$select=id,displayName");
    return { detail: `${(data.value || []).length ? "readable" : "empty"} on ${side}` };
  },
  exchange_mailbox: async (token, side) => {
    const data = await graphGet(token, "/users?$top=5&$select=id,mail");
    const withMail = (data.value || []).filter((u) => u.mail).length;
    return { detail: `${withMail} mailbox(es) sampled on ${side}` };
  },
  sharepoint_site: async (token, side) => {
    const root = await graphGet(token, "/sites/root?$select=id,webUrl");
    return { detail: `root site ${root.webUrl || "unavailable"} on ${side}` };
  },
  teams: async (token, side) => {
    const data = await graphGet(
      token,
      "/groups?$filter=resourceProvisioningOptions/Any(x:x eq 'Team')&$select=id,displayName&$top=5",
    );
    return { detail: `${(data.value || []).length} team(s) sampled on ${side}` };
  },
};

const WORKLOAD_PERMISSIONS = {
  aad_user: "User.ReadWrite.All, Directory.ReadWrite.All",
  aad_group: "Group.ReadWrite.All, Directory.ReadWrite.All",
  exchange_mailbox: "Mail.ReadWrite, MailboxSettings.ReadWrite, Mail.Read (source)",
  sharepoint_site: "Sites.FullControl.All, Files.ReadWrite.All",
  teams: "Team.Create, TeamSettings.ReadWrite.All, Group.ReadWrite.All (messages: Teamwork.Migrate.All)",
};

export async function assessWorkload({ srcToken, tgtToken, workload }) {
  const findings = [];
  const probe = PROBES[workload];
  if (!probe) return findings;

  for (const [token, side] of [[srcToken, "source"], [tgtToken, "target"]]) {
    try {
      const result = await probe(token, side);
      findings.push({ workload, check: `${side} connectivity`, ok: true, detail: result.detail });
    } catch (e) {
      findings.push({
        workload,
        check: `${side} connectivity`,
        ok: false,
        detail: e.message,
        recommendation: `Grant the app registration: ${WORKLOAD_PERMISSIONS[workload]}`,
      });
    }
  }

  if (workload === "sharepoint_site") {
    findings.push({
      workload,
      check: "version history",
      ok: false,
      detail: "Graph copies the current version of each file only.",
      recommendation:
        "Use the SharePoint Migration API (SPO) or ShareGate/Migration Manager for version history, taxonomy terms and full permission inheritance.",
    });
  }
  if (workload === "exchange_mailbox") {
    findings.push({
      workload,
      check: "large mailbox handling",
      ok: false,
      detail: "Graph copies up to 6 folders × 40 messages per run, with attachments under 3 MB.",
      recommendation:
        "For mailboxes above ~5 GB use a cross-tenant mailbox move (New-MigrationBatch) or a SaaS migration tool; the generated PowerShell runbook includes it.",
    });
  }
  if (workload === "teams") {
    findings.push({
      workload,
      check: "channel message history",
      ok: false,
      detail: "Team, channel and membership structure migrate over Graph.",
      recommendation:
        "Channel messages need the Teams Export API with Teamwork.Migrate.All granted and consented in the target tenant.",
    });
  }

  return findings;
}