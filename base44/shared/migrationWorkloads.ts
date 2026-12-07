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
  graphPostAction,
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

// Graph message copy is only viable for small mailboxes; anything above this is a
// cross-tenant mailbox move (New-MigrationBatch) instead of a partial copy.
const LARGE_MAILBOX_BYTES = 5 * 1024 * 1024 * 1024;
const MAX_MESSAGE_IMPORT = 100;
const MAX_MESSAGE_CHANNELS = 10;
const MAX_REPLIES_PER_MESSAGE = 10;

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

// Mailbox sizes come from the mailbox usage report. Without Reports.Read.All the
// size stays unknown and the Graph copy path remains in charge.
async function getMailboxSizes(token) {
  const sizes = new Map();
  try {
    const report = await graphGet(
      token,
      "/reports/getMailboxUsageDetail(period='D30')?$format=application/json",
    );
    for (const row of report.value || []) {
      const key = String(row.userPrincipalName || "").toLowerCase();
      const bytes = Number(row.storageUsedInBytes || 0);
      if (key && bytes > 0) sizes.set(key, bytes);
    }
  } catch {
    // report not permitted - sizes stay unknown
  }
  return sizes;
}

function sizeLabel(bytes) {
  if (!bytes) return null;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export async function discoverMailboxes(token) {
  const users = await graphGetAll(
    token,
    "https://graph.microsoft.com/v1.0/users?$select=id,displayName,mail,userPrincipalName,accountEnabled,assignedLicenses,jobTitle,department&$top=999",
  );
  const sizes = await getMailboxSizes(token);
  return users
    .filter((u) => u.mail)
    .map((u) => {
      const sizeBytes = sizes.get(String(u.mail).toLowerCase()) || 0;
      return {
        source_id: u.id,
        name: u.displayName || u.mail,
        identifier: u.mail,
        size_bytes: sizeBytes,
        move_required: sizeBytes >= LARGE_MAILBOX_BYTES,
        detail: [
          (u.assignedLicenses || []).length > 0 ? "licensed" : "no licence",
          u.accountEnabled ? "enabled" : "disabled",
          sizeLabel(sizeBytes),
          sizeBytes >= LARGE_MAILBOX_BYTES ? "cross-tenant move" : null,
          !sizeBytes && sizes.size === 0 ? "size unavailable" : null,
          u.department || null,
        ].filter(Boolean).join(" · "),
      };
    });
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

export async function migrateMailbox({
  srcToken,
  tgtToken,
  sourceId,
  domain,
  incrementalFrom,
  forceBatch,
}) {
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

  // 3. size gate — above ~5 GB Graph copies only a small window, so the mailbox is
  //    routed to a cross-tenant move (New-MigrationBatch) for full fidelity instead.
  const sizes = await getMailboxSizes(srcToken);
  const sizeBytes = sizes.get(String(source.mail || "").toLowerCase()) || 0;
  const sizeGb = sizeBytes ? Math.round((sizeBytes / (1024 * 1024 * 1024)) * 10) / 10 : 0;

  if (forceBatch || sizeBytes >= LARGE_MAILBOX_BYTES) {
    const targetAddress = rewriteUpn(source.userPrincipalName || source.mail, domain);
    pushLog(log, {
      step: "size",
      result: sizeGb
        ? `${sizeGb} GB - ${sizeBytes >= LARGE_MAILBOX_BYTES ? "above the 5 GB Graph copy threshold" : "routed to a cross-tenant move by operator"}`
        : "size unavailable - routed to a cross-tenant move by operator",
    });
    pushLog(log, {
      step: "cross-tenant move",
      result:
        "queued for New-MigrationBatch - full fidelity (all folders, calendar, contacts, attachments, permissions)",
    });
    return {
      status: "needs_review",
      phase: sizeGb ? `cross-tenant move required (${sizeGb} GB)` : "cross-tenant move required",
      target_id: targetUser.id,
      items_total: 0,
      items_migrated: 0,
      bytes_total: sizeBytes,
      checkpoint: {
        mode: "cross_tenant_move",
        size_bytes: sizeBytes,
        csv: `EmailAddress,TargetAddress\n${source.mail},${targetAddress}`,
        target_delivery_domain: domain,
      },
      error: `Mailbox is ${sizeGb} GB. Run section 3 of the Exchange runbook on the target tenant (New-MigrationBatch with cross-tenant-mailboxes.csv and the target delivery domain) to move it in full.`,
      log,
    };
  }
  pushLog(log, {
    step: "size",
    result: sizeBytes ? `${sizeGb} GB - within the Graph copy threshold` : "size unavailable - Graph copy",
  });

  // 4. folders + messages (incremental when a cursor date is supplied)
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

async function copyDrive({ srcToken, tgtToken, sourceId, targetSiteId, log, incrementalFrom }) {
  let filesCopied = 0;
  let foldersCreated = 0;
  let skipped = 0;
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
        `${childrenUrl(sourceId, path)}?$select=id,name,folder,file,size,lastModifiedDateTime&$top=100`,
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
      // Copy if newer: an incremental run only re-copies files whose modified date
      // moved since the previous run. Deletions and permission-only changes do not sync.
      if (incrementalFrom && child.lastModifiedDateTime && child.lastModifiedDateTime <= incrementalFrom) {
        skipped++;
        continue;
      }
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
    result: `${filesCopied} file(s) and ${foldersCreated} folder(s) copied (${Math.round(bytes / 1024 / 1024)} MB)${skipped ? `, ${skipped} unchanged file(s) skipped` : ""}`,
    failed,
  });
  return { filesCopied, foldersCreated, skipped, failed, bytes };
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

export async function migrateSite({ srcToken, tgtToken, sourceId, incrementalFrom }) {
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
  const drive = await copyDrive({ srcToken, tgtToken, sourceId, targetSiteId: site.id, log, incrementalFrom });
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

// Channel message history needs the Teams Export API: ChannelMessage.Read.All to read
// the source and Teamwork.Migrate.All to import into a team created in migration mode.
async function canReadChannelMessages(srcToken, teamId) {
  try {
    const channels = await graphGet(srcToken, `/teams/${enc(teamId)}/channels?$select=id&$top=1`);
    const first = (channels.value || [])[0];
    if (!first?.id) return false;
    await graphGet(srcToken, `/teams/${enc(teamId)}/channels/${enc(first.id)}/messages?$top=1`);
    return true;
  } catch {
    return false;
  }
}

async function createTeam(tgtToken, group, migrationMode) {
  const body = {
    template: "standard",
    displayName: group.displayName,
    description: group.description || "",
    visibility: group.visibility || "private",
  };
  if (migrationMode) {
    body["@microsoft.graph.teamCreationMode"] = "migration";
    if (group.createdDateTime) body.createdDateTime = group.createdDateTime;
  }
  return await graphPost(tgtToken, "/teams", body);
}

async function mapMessageSender({ srcToken, tgtToken, senderId, domain, cache }) {
  if (!senderId) return null;
  if (cache.has(senderId)) return cache.get(senderId);
  let mapped = null;
  try {
    const srcUser = await graphGet(
      srcToken,
      `/users/${enc(senderId)}?$select=id,userPrincipalName,mail,displayName`,
    );
    const tgtUser = await findTargetUser(
      tgtToken,
      rewriteUpn(srcUser.userPrincipalName, domain),
      srcUser.mail,
    );
    if (tgtUser?.id) {
      mapped = { id: tgtUser.id, displayName: tgtUser.displayName || srcUser.displayName };
    }
  } catch {
    mapped = null;
  }
  cache.set(senderId, mapped);
  return mapped;
}

function messagePayload(message, sender) {
  const payload = {
    createdDateTime: message.createdDateTime,
    body: { contentType: "html", content: message.body?.content || "" },
  };
  if (sender) payload.from = { user: { id: sender.id, displayName: sender.displayName } };
  return payload;
}

async function importChannelMessages({
  srcToken,
  tgtToken,
  sourceTeamId,
  targetTeamId,
  sourceChannelId,
  targetChannelId,
  channelName,
  domain,
  budget,
  cache,
  log,
}) {
  let imported = 0;
  let replies = 0;
  let failed = 0;

  let messages = [];
  try {
    const data = await graphGet(
      srcToken,
      `/teams/${enc(sourceTeamId)}/channels/${enc(sourceChannelId)}/messages?$top=50`,
    );
    messages = (data.value || []).filter((m) => !m.messageType || m.messageType === "message");
  } catch (e) {
    pushLog(log, {
      step: "messages",
      channel: channelName,
      result: "source messages not readable",
      error: e.message,
    });
    return { imported, replies, failed };
  }

  for (const message of messages) {
    if (budget.left <= 0) break;
    const sender = await mapMessageSender({
      srcToken,
      tgtToken,
      senderId: message.from?.user?.id,
      domain,
      cache,
    });

    let created = null;
    try {
      created = await graphPost(
        tgtToken,
        `/teams/${enc(targetTeamId)}/channels/${enc(targetChannelId)}/messages`,
        messagePayload(message, sender),
      );
      imported++;
      budget.left--;
    } catch {
      failed++;
      continue;
    }

    if (!created?.id || budget.left <= 0) continue;
    try {
      const replyData = await graphGet(
        srcToken,
        `/teams/${enc(sourceTeamId)}/channels/${enc(sourceChannelId)}/messages/${enc(message.id)}/replies?$top=${MAX_REPLIES_PER_MESSAGE}`,
      );
      for (const reply of (replyData.value || []).slice(0, MAX_REPLIES_PER_MESSAGE)) {
        if (budget.left <= 0) break;
        const replySender = await mapMessageSender({
          srcToken,
          tgtToken,
          senderId: reply.from?.user?.id,
          domain,
          cache,
        });
        try {
          await graphPost(
            tgtToken,
            `/teams/${enc(targetTeamId)}/channels/${enc(targetChannelId)}/messages/${enc(created.id)}/replies`,
            messagePayload(reply, replySender),
          );
          replies++;
          budget.left--;
        } catch {
          failed++;
        }
      }
    } catch {
      // replies are optional context - the root message already imported
    }
  }

  pushLog(log, {
    step: "messages",
    channel: channelName,
    result: `${imported} message(s), ${replies} reply(ies) imported`,
    failed,
  });
  return { imported, replies, failed };
}

export async function migrateTeam({ srcToken, tgtToken, sourceId, domain }) {
  const log = [];
  const group = await graphGet(
    srcToken,
    `/groups/${enc(sourceId)}?$select=id,displayName,description,visibility,mailNickname,createdDateTime`,
  );

  // The team must exist in migration mode before messages can be imported into it.
  // Migration mode is only attempted when the source messages are actually readable,
  // and a standard team is created as the fallback.
  let migrationMode = await canReadChannelMessages(srcToken, sourceId);

  let team = null;
  try {
    team = await createTeam(tgtToken, group, migrationMode);
    pushLog(log, {
      step: "team",
      result: migrationMode
        ? "team creation started in migration mode (channel messages enabled)"
        : "team creation started in target",
    });
  } catch (e) {
    if (!migrationMode) {
      pushLog(log, { step: "team", result: "team creation failed", error: e.message });
      return { status: "failed", phase: "team creation failed", error: e.message, log };
    }
    migrationMode = false;
    pushLog(log, {
      step: "team",
      result: "migration mode rejected (Teamwork.Migrate.All missing) - creating a standard team",
      error: e.message,
    });
    try {
      team = await createTeam(tgtToken, group, false);
    } catch (e2) {
      pushLog(log, { step: "team", result: "team creation failed", error: e2.message });
      return { status: "failed", phase: "team creation failed", error: e2.message, log };
    }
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

  const channelMap = [];
  let channelsCreated = 0;
  let channelFailures = 0;
  try {
    const channels = await graphGet(
      srcToken,
      `/teams/${enc(sourceId)}/channels?$select=id,displayName,description,membershipType,createdDateTime`,
    );
    for (const channel of (channels.value || []).filter((c) => c.membershipType !== "private").slice(0, 25)) {
      const body = {
        displayName: channel.displayName,
        description: channel.description || "",
        membershipType: "standard",
      };
      if (migrationMode) {
        body["@microsoft.graph.channelCreationMode"] = "migration";
        if (channel.createdDateTime) body.createdDateTime = channel.createdDateTime;
      }
      try {
        const created = await graphPost(tgtToken, `/teams/${enc(teamId)}/channels`, body);
        channelsCreated++;
        if (created?.id) {
          channelMap.push({ source: channel.id, target: created.id, name: channel.displayName });
        }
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

  // Channel message history (Teams Export API). Bounded per run so the invocation
  // stays inside its time budget; the generated runbook covers the full history.
  const messages = { imported: 0, replies: 0, failed: 0 };
  if (migrationMode && channelMap.length) {
    const budget = { left: MAX_MESSAGE_IMPORT };
    const cache = new Map();
    for (const channel of channelMap.slice(0, MAX_MESSAGE_CHANNELS)) {
      if (budget.left <= 0) break;
      const stats = await importChannelMessages({
        srcToken,
        tgtToken,
        sourceTeamId: sourceId,
        targetTeamId: teamId,
        sourceChannelId: channel.source,
        targetChannelId: channel.target,
        channelName: channel.name,
        domain,
        budget,
        cache,
        log,
      });
      messages.imported += stats.imported;
      messages.replies += stats.replies;
      messages.failed += stats.failed;
    }
    if (budget.left <= 0) {
      pushLog(log, {
        step: "messages",
        result: `import window of ${MAX_MESSAGE_IMPORT} message(s) reached - continue the full history with the generated Export API runbook`,
      });
    }
  } else if (!migrationMode) {
    pushLog(log, {
      step: "messages",
      result:
        "channel messages not imported - grant ChannelMessage.Read.All and Teamwork.Migrate.All (application) and consent them to import history",
    });
  }

  if (migrationMode) {
    try {
      await graphPostAction(tgtToken, `/teams/${enc(teamId)}/completeMigration`);
      pushLog(log, { step: "complete migration", result: "team finalised and visible to members" });
    } catch (e) {
      pushLog(log, { step: "complete migration", result: "could not finalise the team", error: e.message });
    }
  }

  const imported = messages.imported + messages.replies;
  return {
    status: "completed",
    phase: migrationMode ? `team migrated, ${imported} message(s) imported` : "team migrated",
    target_id: teamId,
    items_total: channelsCreated + channelFailures + membersAdded + imported + messages.failed,
    items_migrated: channelsCreated + membersAdded + imported,
    items_failed: channelFailures + messages.failed,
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
        "Use the SharePoint Migration API (SPO) or a migration tool with CSOM access for version history, taxonomy terms and full permission inheritance.",
    });
  }
  if (workload === "exchange_mailbox") {
    findings.push({
      workload,
      check: "large mailbox handling",
      ok: true,
      detail:
        "Mailboxes under 5 GB copy over Graph (settings, rules, 6 folders x 40 messages per run). Mailboxes above 5 GB are routed to a cross-tenant move instead of a partial Graph copy.",
      recommendation:
        "Run section 3 of the Exchange runbook on the target tenant: New-MigrationBatch with the generated cross-tenant-mailboxes.csv and the target delivery domain.",
    });
  }
  if (workload === "teams") {
    let readable = false;
    let detail = "Team, channel and membership structure migrate over Graph.";
    try {
      const sample = await graphGet(
        srcToken,
        "/groups?$filter=resourceProvisioningOptions/Any(x:x eq 'Team')&$select=id&$top=1",
      );
      const first = (sample.value || [])[0];
      if (first?.id) readable = await canReadChannelMessages(srcToken, first.id);
      detail = readable
        ? "Team, channel and membership structure migrate over Graph and channel messages import into a team created in migration mode."
        : "Team, channel and membership structure migrate over Graph; channel messages are not readable with the current permissions.";
    } catch (e) {
      detail = `Channel message history could not be probed: ${e.message}`;
    }
    findings.push({
      workload,
      check: "channel message history",
      ok: readable,
      detail,
      recommendation: readable
        ? "Messages import with Teamwork.Migrate.All (up to 100 per run); the generated runbook covers the full history with the Teams Export API."
        : "Grant ChannelMessage.Read.All and Teamwork.Migrate.All as application permissions, consent them in the target tenant, then re-run the team task.",
    });
  }

  return findings;
}