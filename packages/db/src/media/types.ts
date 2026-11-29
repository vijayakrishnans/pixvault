// Media (Pixvault) control-plane types. Every row is org-scoped; every repository method takes orgId first.

export type MediaRepositoryError =
  | { kind: "not_found" }
  | { kind: "conflict"; entity: string }
  | { kind: "internal"; message: string };

export type MediaResult<T> = { ok: true; value: T } | { ok: false; error: MediaRepositoryError };

export type LibraryRoleValue = "manager" | "editor" | "uploader" | "viewer";
export type PrincipalKindValue = "member" | "guest";

export interface Library {
  id: string;
  orgId: string;
  projectId: string;
  slug: string;
  name: string;
  visibilityDefault: "public" | "private";
  everyoneInOrg: boolean;
  moderationLevel: "off" | "standard" | "strict";
  retentionDays: number;
  settingsJson: string;
  status: "active" | "archived";
  /** Serving identity (220_media_serving): null until captured for libraries created before PV3. */
  orgSlug: string | null;
  signingKey: string | null;
  signingKeyVersion: number;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
}

export interface LibraryMember {
  orgId: string;
  libraryId: string;
  principalKind: PrincipalKindValue;
  principalId: string;
  email: string | null;
  role: LibraryRoleValue;
  createdAt: Date;
}

export interface LibraryInvitation {
  id: string;
  orgId: string;
  libraryId: string;
  emailLower: string;
  role: "uploader" | "viewer";
  createdBy: string;
  createdAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
}

export interface StorageBackend {
  id: string;
  orgId: string;
  libraryId: string;
  kind: "managed-r2" | "s3-compatible";
  prefix: string;
  status: string;
  /** s3-compatible only. */
  endpoint?: string | null;
  region?: string | null;
  bucket?: string | null;
  pathStyle?: boolean;
  /** Envelope-encrypted credentials (only storage-worker can open them). */
  credentialRef?: string | null;
  lastCheckAt?: string | null;
  lastError?: string | null;
  createdAt?: string;
}

export interface StorageBackendInput {
  id: string;
  orgId: string;
  libraryId: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  pathStyle: boolean;
  credentialRef: string;
  status: "active" | "pending";
  at: Date;
}

export interface CreateLibraryInput {
  id: string;
  orgId: string;
  projectId: string;
  slug: string;
  name: string;
  visibilityDefault: "public" | "private";
  everyoneInOrg: boolean;
  settingsJson: string;
  createdBy: string;
  /** The creator, added as manager. Omitted when the creator is a service principal. */
  creator?: { principalId: string; email: string | null } | undefined;
  storageBackendId: string;
  orgSlug?: string | null | undefined;
  signingKey?: string | null | undefined;
  createdAt: Date;
}

export interface UpdateLibraryInput {
  name?: string | undefined;
  visibilityDefault?: "public" | "private" | undefined;
  everyoneInOrg?: boolean | undefined;
  moderationLevel?: "off" | "standard" | "strict" | undefined;
  retentionDays?: number | undefined;
  settingsJson?: string | undefined;
  updatedAt: Date;
}

export interface UpsertMemberInput {
  orgId: string;
  libraryId: string;
  principalKind: PrincipalKindValue;
  principalId: string;
  email: string | null;
  role: LibraryRoleValue;
  createdBy: string;
  at: Date;
}

export interface CreateInvitationInput {
  id: string;
  orgId: string;
  libraryId: string;
  emailLower: string;
  role: "uploader" | "viewer";
  createdBy: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface OrgUsage {
  storageBytes: number;
  uploadsThisMonth: number;
  uploadBytesThisMonth: number;
}

export interface OrgLimitOverrides {
  storageBytesLimit: number | null;
  uploadsPerMonthLimit: number | null;
  maxFileBytes: number | null;
}

export interface MediaRepository {
  createLibrary(input: CreateLibraryInput): Promise<MediaResult<Library>>;
  getLibrary(orgId: string, libraryId: string): Promise<MediaResult<Library>>;
  /** Active libraries in one org, oldest first. */
  listLibraries(orgId: string): Promise<MediaResult<Library[]>>;
  updateLibrary(orgId: string, libraryId: string, input: UpdateLibraryInput): Promise<MediaResult<Library>>;
  archiveLibrary(orgId: string, libraryId: string, at: Date): Promise<MediaResult<Library>>;

  listMembers(orgId: string, libraryId: string): Promise<MediaResult<LibraryMember[]>>;
  /** Every library role the principal holds in one org (all libraries). */
  listPrincipalRoles(orgId: string, principalId: string): Promise<MediaResult<LibraryMember[]>>;
  /** Orgs and libraries where the principal is a guest, across orgs (for the guest's library list). */
  listGuestMemberships(principalId: string): Promise<MediaResult<LibraryMember[]>>;
  upsertMember(input: UpsertMemberInput): Promise<MediaResult<LibraryMember>>;
  removeMember(orgId: string, libraryId: string, principalId: string): Promise<MediaResult<true>>;
  countManagers(orgId: string, libraryId: string): Promise<MediaResult<number>>;

  createInvitation(input: CreateInvitationInput): Promise<MediaResult<LibraryInvitation>>;
  listOpenInvitations(orgId: string, libraryId: string, now: Date): Promise<MediaResult<LibraryInvitation[]>>;
  revokeInvitation(orgId: string, libraryId: string, invitationId: string, at: Date): Promise<MediaResult<true>>;
  /** Open, unexpired invitations for one email, across orgs. */
  listInvitationsForEmail(emailLower: string, now: Date): Promise<MediaResult<LibraryInvitation[]>>;
  /** Mark accepted and add the guest member, atomically. */
  acceptInvitation(invitation: LibraryInvitation, principalId: string, at: Date): Promise<MediaResult<LibraryMember>>;

  getStorageBackend(orgId: string, libraryId: string): Promise<MediaResult<StorageBackend>>;
  /** One backend by id, within its org and library (PV7). */
  getStorageBackendById(orgId: string, libraryId: string, id: string): Promise<MediaResult<StorageBackend>>;
  listStorageBackends(orgId: string, libraryId: string): Promise<MediaResult<StorageBackend[]>>;
  createStorageBackend(input: StorageBackendInput): Promise<MediaResult<StorageBackend>>;
  /** Record a health check: active with no error, or error with the S3 code. */
  recordStorageCheck(id: string, ok: boolean, errorCode: string | null, at: Date): Promise<MediaResult<true>>;
  retireStorageBackend(orgId: string, libraryId: string, id: string, at: Date): Promise<MediaResult<true>>;
  /** Make a backend the library's current one (end of a migration, PV-47). */
  activateStorageBackend(orgId: string, libraryId: string, id: string, at: Date): Promise<MediaResult<true>>;
  /** A pending backend whose migration failed: retired, with the error code. */
  failStorageBackend(orgId: string, libraryId: string, id: string, errorCode: string, at: Date): Promise<MediaResult<true>>;

  /** Fill in a library's org slug and signing key where they're missing (never overwrites). */
  setServingIdentity(orgId: string, libraryId: string, orgSlug: string, signingKey: string, at: Date): Promise<MediaResult<Library>>;
  /** Stored bytes (all time) and this month's uploads for one org. `month` is 'YYYY-MM'. */
  getUsage(orgId: string, month: string): Promise<MediaResult<OrgUsage>>;
  getLimitOverrides(orgId: string): Promise<MediaResult<OrgLimitOverrides | null>>;
  /** Count one committed upload: +1 upload and +bytes this month; +storedBytes to the stored total (0 when deduplicated). */
  recordUpload(orgId: string, month: string, bytes: number, storedBytes: number, at: Date): Promise<MediaResult<true>>;
  /** Release stored bytes when a blob is purged. Never goes below zero. */
  releaseStorage(orgId: string, bytes: number, at: Date): Promise<MediaResult<true>>;
  /** Add stored bytes without counting an upload (e.g. a sanitized copy of an image). */
  addStorage(orgId: string, bytes: number, at: Date): Promise<MediaResult<true>>;
  /** True when the org has no active or trialing subscription to a paid plan. */
  orgIsOnFreePlan(orgId: string): Promise<MediaResult<boolean>>;
  /** The org's current plan (the highest-priced active or trialing subscription) and its media entitlements. */
  getMediaPlan(orgId: string): Promise<MediaResult<{ planCode: string | null; planName: string | null; entitlements: Record<string, { enabled: boolean; limit: number | null }> }>>;
  recordPipelineFailure(input: PipelineFailureInput): Promise<MediaResult<true>>;
  listPipelineFailures(filter: { orgId?: string; libraryId?: string; status?: "open" | "replayed" | "resolved"; limit: number }): Promise<MediaResult<PipelineFailure[]>>;
  /** Record a report; a file with an open case gets its report count raised instead of a new case. */
  reportAbuse(input: AbuseReportInput): Promise<MediaResult<{ caseId: string; created: boolean }>>;
  listAbuseCases(filter: { status?: AbuseCase["status"]; limit: number }): Promise<MediaResult<AbuseCase[]>>;
  getAbuseCase(id: string): Promise<MediaResult<AbuseCase>>;
  decideAbuseCase(id: string, status: "actioned" | "dismissed", decidedBy: string, note: string | null, at: Date): Promise<MediaResult<AbuseCase>>;
  isPlatformOperator(subjectId: string): Promise<MediaResult<boolean>>;
  getOrgSuspension(orgId: string): Promise<MediaResult<{ suspendedAt: string; reason: string | null } | null>>;
  setOrgSuspension(orgId: string, suspended: boolean, reason: string | null, decidedBy: string, at: Date): Promise<MediaResult<true>>;
  /** Emails of platform users by id (uuid), for mention emails. Unknown ids are left out. */
  userEmails(userIds: string[]): Promise<MediaResult<Map<string, string>>>;
  // share links (PV6)
  createShareLink(input: ShareLinkInput): Promise<MediaResult<ShareLink>>;
  listShareLinks(orgId: string, libraryId: string, filter: { targetKind?: ShareLink["targetKind"]; targetId?: string; limit: number }): Promise<MediaResult<ShareLink[]>>;
  getShareLink(orgId: string, libraryId: string, id: string): Promise<MediaResult<ShareLink>>;
  /** By token hash, across every org (the token is the whole credential). */
  getShareLinkByTokenHash(tokenHash: string): Promise<MediaResult<ShareLink>>;
  revokeShareLink(orgId: string, libraryId: string, id: string, at: Date): Promise<MediaResult<ShareLink>>;
  recordShareOpen(id: string, at: Date): Promise<MediaResult<true>>;
  /** Count one download if the link is live and under its limit; false when the limit is reached. */
  consumeShareDownload(id: string, at: Date): Promise<MediaResult<boolean>>;
  // upload links (PV6)
  createImportSource(input: { id: string; orgId: string; libraryId: string; kind: ImportSourceKind; config: Record<string, unknown>; credentialRef: string; createdBy: string; at: Date }): Promise<MediaResult<ImportSourceRow>>;
  getImportSource(orgId: string, libraryId: string, id: string): Promise<MediaResult<ImportSourceRow>>;
  /** Wipe the source's credential; the row stays as the record. */
  forgetImportSource(orgId: string, libraryId: string, id: string, at: Date): Promise<MediaResult<boolean>>;
  createImportJob(input: { orgId: string; libraryId: string; source: ImportSource; sourceRef: string; label: string; stats: ImportStats; manifestKey: string | null; createdBy: string; at: Date }): Promise<MediaResult<ImportJob>>;
  getImportJob(orgId: string, libraryId: string, id: string): Promise<MediaResult<ImportJob>>;
  listImportJobs(orgId: string, libraryId: string): Promise<MediaResult<ImportJob[]>>;
  countActiveImports(orgId: string, libraryId: string): Promise<MediaResult<number>>;
  /** Update a job unless it already ended (a canceled job stays canceled). Returns the row as it now is. */
  updateImportJob(orgId: string, libraryId: string, id: string, patch: { status?: ImportStatus; stats?: ImportStats; error?: string | null; finishedAt?: Date | null; manifestKey?: string | null }, at: Date): Promise<MediaResult<ImportJob>>;
  addNotifications(inputs: NotificationInput[]): Promise<MediaResult<number>>;
  /** Newest first, created after `since`, before the `before` cursor if given. */
  listNotifications(recipient: string, since: Date, before: string | null, limit: number): Promise<MediaResult<MediaNotification[]>>;
  markNotificationsRead(recipient: string, ids: string[] | null, at: Date): Promise<MediaResult<number>>;
  pruneNotifications(recipient: string, olderThan: Date): Promise<MediaResult<number>>;
  createApiKey(input: ApiKeyInput): Promise<MediaResult<ApiKey>>;
  listApiKeys(orgId: string, libraryId: string): Promise<MediaResult<ApiKey[]>>;
  countActiveApiKeys(orgId: string, libraryId: string, at: Date): Promise<MediaResult<number>>;
  getApiKeyByHash(keyHash: string): Promise<MediaResult<ApiKey>>;
  revokeApiKey(orgId: string, libraryId: string, id: string, by: string, at: Date): Promise<MediaResult<ApiKey>>;
  touchApiKey(id: string, at: Date): Promise<MediaResult<boolean>>;
  createUploadLink(input: UploadLinkInput): Promise<MediaResult<UploadLink>>;
  listUploadLinks(orgId: string, libraryId: string, limit: number): Promise<MediaResult<UploadLink[]>>;
  getUploadLinkByTokenHash(tokenHash: string): Promise<MediaResult<UploadLink>>;
  revokeUploadLink(orgId: string, libraryId: string, id: string, at: Date): Promise<MediaResult<UploadLink>>;
  /** Reserve one file of `bytes` against the link's limits; false when a limit would be passed or the link is gone. */
  reserveUpload(link: UploadLink, bytes: number, at: Date): Promise<MediaResult<boolean>>;
  /** Give back a reservation whose upload failed. */
  releaseUpload(id: string, bytes: number): Promise<MediaResult<true>>;
  /** Mark a file's open failures replayed or resolved. */
  settlePipelineFailures(orgId: string, libraryId: string, fileId: string, status: "replayed" | "resolved", at: Date): Promise<MediaResult<true>>;
}

export interface UploadLinkLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  /** MIME patterns like "image/*" or "application/pdf"; empty means any type the library allows. */
  allowedTypes: string[];
}

/** A credentialed import source (PV-63). Only storage-worker opens credentialRef. */
export type ImportSourceKind = "s3" | "webdav" | "channels";
export interface ImportSourceRow {
  id: string;
  orgId: string;
  libraryId: string;
  kind: ImportSourceKind;
  config: Record<string, unknown>;
  credentialRef: string | null;
  createdBy: string;
  createdAt: string;
  forgottenAt: string | null;
}

/** An import job (PV10). */
export type ImportSource = "imgbed-export" | "telegram" | "discord" | "hf" | "webdav" | "s3";
export type ImportStatus = "queued" | "running" | "succeeded" | "failed" | "canceled";
export interface ImportStats {
  total: number;
  imported: number;
  deduplicated: number;
  skipped: number;
  failed: number;
  /** Up to 100 failures: the source's id for the file and a short reason code. */
  failures: { item: string; reason: string }[];
}
export interface ImportJob {
  id: string;
  orgId: string;
  libraryId: string;
  source: ImportSource;
  sourceRef: string;
  label: string;
  status: ImportStatus;
  stats: ImportStats;
  manifestKey: string | null;
  error: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

/** An in-app notification (PV-51). `data` is display text only. */
export type NotificationKind = "comment_mention" | "library_role" | "upload_received";
export interface MediaNotification {
  id: string;
  orgId: string;
  libraryId: string;
  recipient: string;
  kind: NotificationKind;
  actor: string | null;
  fileId: string | null;
  data: Record<string, unknown>;
  createdAt: string;
  readAt: string | null;
}

export interface NotificationInput {
  orgId: string;
  libraryId: string;
  recipient: string;
  kind: NotificationKind;
  actor: string | null;
  fileId: string | null;
  data: Record<string, unknown>;
  /** Same key → one row. With `bump`, a repeat adds 1 to data.count and marks it unread again; otherwise it's ignored. */
  dedupeKey: string;
  bump?: boolean;
  at: Date;
}

/** A library API key (PV9). Only the hash of the secret is stored. */
export type ApiKeyRole = "viewer" | "uploader" | "editor";
export interface ApiKey {
  id: string;
  orgId: string;
  libraryId: string;
  label: string;
  role: ApiKeyRole;
  prefix: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface ApiKeyInput {
  orgId: string;
  libraryId: string;
  label: string;
  role: ApiKeyRole;
  prefix: string;
  keyHash: string;
  createdBy: string;
  expiresAt: Date | null;
  at: Date;
}

export interface UploadLink {
  id: string;
  orgId: string;
  libraryId: string;
  folderPath: string;
  label: string;
  tokenHash: string;
  limits: UploadLinkLimits;
  requiresReview: boolean;
  uploads: number;
  bytes: number;
  createdBy: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface UploadLinkInput {
  orgId: string;
  libraryId: string;
  folderPath: string;
  label: string;
  tokenHash: string;
  limits: UploadLinkLimits;
  requiresReview: boolean;
  expiresAt: Date | null;
  createdBy: string;
  at: Date;
}

export interface ShareLink {
  id: string;
  orgId: string;
  libraryId: string;
  targetKind: "file" | "folder" | "collection";
  /** File id (uuid), folder path, or collection id. */
  targetId: string;
  targetLabel: string;
  mode: "view" | "download";
  tokenHash: string;
  /** "pbkdf2-sha256$<iterations>$<salt b64url>$<hash b64url>", or null. Never leaves media-worker. */
  passwordHash: string | null;
  expiresAt: string | null;
  maxDownloads: number | null;
  downloads: number;
  opens: number;
  lastOpenedAt: string | null;
  createdBy: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface ShareLinkInput {
  orgId: string;
  libraryId: string;
  targetKind: ShareLink["targetKind"];
  targetId: string;
  targetLabel: string;
  mode: ShareLink["mode"];
  tokenHash: string;
  passwordHash: string | null;
  expiresAt: Date | null;
  maxDownloads: number | null;
  createdBy: string;
  at: Date;
}

export interface PipelineFailureInput {
  orgId: string;
  libraryId: string;
  fileId: string;
  sha256: string;
  step: string;
  errorName: string;
  at: Date;
}

export interface PipelineFailure {
  id: string;
  orgId: string;
  libraryId: string;
  fileId: string;
  sha256: string;
  step: string;
  errorName: string;
  status: "open" | "replayed" | "resolved";
  createdAt: string;
  resolvedAt: string | null;
}

export const ABUSE_CATEGORIES = ["csam", "sexual", "violence", "hate", "harassment", "copyright", "malware", "spam", "other"] as const;
export type AbuseCategory = (typeof ABUSE_CATEGORIES)[number];

export interface AbuseReportInput {
  orgId: string;
  libraryId: string;
  fileId: string;
  sha256: string;
  category: AbuseCategory;
  details: string | null;
  reporterEmail: string | null;
  at: Date;
}

export interface AbuseCase {
  id: string;
  orgId: string;
  libraryId: string;
  fileId: string;
  sha256: string;
  category: AbuseCategory;
  details: string | null;
  reporterEmail: string | null;
  reportCount: number;
  status: "open" | "actioned" | "dismissed";
  decidedBy: string | null;
  decisionNote: string | null;
  createdAt: string;
  updatedAt: string;
}
