import { ensureDatabase } from "./bootstrap";
import { getDb, queryDatabase } from "./index";
import { Prisma } from "@/generated/prisma/client";
import { branchScopeIds, departmentScopeIds, isFullAccess, isNationwideProfessionalAccess } from "@/lib/authorization";
import type { AppUser } from "@/lib/types";
import { displayedContentValue, defaultPublicContent, type PublicContentValues } from "@/lib/public-content";

export interface DashboardMetrics {
  registeredUsers: number;
  applicants: number;
  awaitingReview: number;
  reserve: number;
  members: number;
  rejected: number;
}

export interface ApplicationListRow {
  id: string;
  fullName: string;
  email: string;
  cityDistrict: string;
  workplace: string | null;
  position: string | null;
  status: string;
  submittedAt: string;
  branchId: string;
  branchName: string;
}

export interface ApplicationCandidateListRow {
  personId: string;
  applicationId: string | null;
  fullName: string;
  email: string;
  cityDistrict: string;
  workplace: string | null;
  position: string | null;
  membershipStatus: "registered_user" | "applicant";
  activityAt: string;
  branchId: string | null;
  branchName: string | null;
}

export async function getMembershipApplicationDraft(user: AppUser) {
  await ensureDatabase();
  const draft = await getDb().membershipApplicationDraft.findFirst({
    where: { userId: user.id, personId: user.profileId },
    include: {
      documents: {
        where: { status: "active", archivedAt: null },
        select: { id: true, originalName: true, mimeType: true, sizeBytes: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!draft) return null;
  return {
    id: draft.id,
    surname: draft.surname ?? "",
    givenName: draft.givenName ?? "",
    patronymic: draft.patronymic ?? "",
    birthDate: draft.birthDate?.toISOString().slice(0, 10) ?? "",
    regionCode: draft.regionCode ?? "",
    cityDistrict: draft.cityDistrict ?? "",
    phone: draft.phone ?? "",
    workplace: draft.workplace ?? "",
    position: draft.position ?? "",
    educationLevelCode: draft.educationLevelCode ?? "",
    educationInstitution: draft.educationInstitution ?? "",
    educationProgram: draft.educationProgram ?? "",
    mathSpecialization: draft.mathSpecialization ?? "",
    achievements: draft.achievements ?? "",
    joiningPurpose: draft.joiningPurpose ?? "",
    source: draft.source,
    termsAccepted: draft.termsAccepted,
    privacyAccepted: draft.privacyAccepted,
    status: draft.status,
    submittedApplicationId: draft.submittedApplicationId,
    updatedAt: draft.updatedAt.toISOString(),
    documents: draft.documents,
  };
}

function scopedBranchIds(user: AppUser) {
  return isFullAccess(user) ? null : branchScopeIds(user);
}

function filteredBranchIds(user: AppUser, requestedBranchId?: string) {
  const scoped = scopedBranchIds(user);
  if (!requestedBranchId) return scoped;
  return scoped ? scoped.filter((branchId) => branchId === requestedBranchId) : [requestedBranchId];
}

function date(value: Date | null) {
  return value?.toISOString() ?? null;
}

export async function getDashboardMetrics(user: AppUser): Promise<DashboardMetrics> {
  await ensureDatabase();
  const branches = scopedBranchIds(user);
  const [metrics] = await queryDatabase<DashboardMetrics>(`
    SELECT
      (SELECT count(*)::int FROM person_profiles WHERE archived_at IS NULL AND membership_status = 'registered_user' AND ($1::text[] IS NULL OR branch_id = ANY($1))) AS "registeredUsers",
      (SELECT count(*)::int FROM person_profiles WHERE archived_at IS NULL AND membership_status = 'applicant' AND ($1::text[] IS NULL OR branch_id = ANY($1))) AS applicants,
      (SELECT count(*)::int FROM membership_applications WHERE archived_at IS NULL AND status = 'awaiting_review' AND ($1::text[] IS NULL OR branch_id = ANY($1))) AS "awaitingReview",
      (SELECT count(*)::int FROM person_profiles WHERE archived_at IS NULL AND membership_status = 'reserve' AND ($1::text[] IS NULL OR branch_id = ANY($1))) AS reserve,
      (SELECT count(*)::int FROM person_profiles WHERE archived_at IS NULL AND membership_status = 'member' AND ($1::text[] IS NULL OR branch_id = ANY($1))) AS members,
      (SELECT count(*)::int FROM membership_applications WHERE archived_at IS NULL AND status = 'rejected' AND ($1::text[] IS NULL OR branch_id = ANY($1))) AS rejected
  `, [branches]);
  return metrics;
}

function candidateSearch(query?: string): Prisma.PersonProfileWhereInput {
  const term = query?.trim().slice(0, 120);
  if (!term) return {};
  return { OR: searchVariants(term).flatMap((value) => [
    { fullName: { contains: value, mode: "insensitive" as const } },
    { email: { contains: value, mode: "insensitive" as const } },
  ]) };
}

export async function listApplicationCandidates(
  user: AppUser,
  limit = 50,
  filters: { membershipStatus?: "registered_user" | "applicant"; branchId?: string; query?: string; offset?: number } = {},
): Promise<ApplicationCandidateListRow[]> {
  await ensureDatabase();
  const branches = filteredBranchIds(user, filters.branchId);
  if (!filters.query && !filters.membershipStatus && !filters.branchId && !filters.offset) {
    return queryDatabase<ApplicationCandidateListRow>(`
      SELECT p.id AS "personId", latest.id AS "applicationId", p.full_name AS "fullName", p.email,
        p.city_district AS "cityDistrict", p.workplace, p.position, p.membership_status AS "membershipStatus",
        to_char(COALESCE(latest.submitted_at, u.created_at, p.created_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "activityAt",
        p.branch_id AS "branchId", b.name AS "branchName"
      FROM person_profiles p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN branches b ON b.id = p.branch_id
      LEFT JOIN LATERAL (
        SELECT id, submitted_at FROM membership_applications
        WHERE person_id = p.id AND archived_at IS NULL ORDER BY submitted_at DESC LIMIT 1
      ) latest ON true
      WHERE p.archived_at IS NULL AND p.membership_status IN ('registered_user', 'applicant')
        AND ($1::text[] IS NULL OR p.branch_id = ANY($1))
      ORDER BY p.membership_status, p.updated_at DESC, p.id LIMIT $2
    `, [branches, limit]);
  }
  const profiles = await getDb().personProfile.findMany({
    where: {
      archivedAt: null,
      ...candidateSearch(filters.query),
      membershipStatus: filters.membershipStatus ?? { in: ["registered_user", "applicant"] },
      ...(branches ? { branchId: { in: branches } } : {}),
    },
    include: {
      user: { select: { createdAt: true } },
      branch: { select: { id: true, name: true } },
      applications: {
        where: { archivedAt: null },
        select: { id: true, submittedAt: true },
        orderBy: { submittedAt: "desc" },
        take: 1,
      },
    },
    orderBy: [{ membershipStatus: "asc" }, { updatedAt: "desc" }, { id: "asc" }],
    skip: filters.offset,
    take: limit,
  });
  return profiles.map((profile) => ({
    personId: profile.id,
    applicationId: profile.applications[0]?.id ?? null,
    fullName: profile.fullName,
    email: profile.email,
    cityDistrict: profile.cityDistrict,
    workplace: profile.workplace,
    position: profile.position,
    membershipStatus: profile.membershipStatus as "registered_user" | "applicant",
    activityAt: (profile.applications[0]?.submittedAt ?? profile.user?.createdAt ?? profile.createdAt).toISOString(),
    branchId: profile.branchId,
    branchName: profile.branch?.name ?? null,
  }));
}

export async function listApplications(
  user: AppUser,
  limit = 50,
  filters: { status?: string; branchId?: string; query?: string; offset?: number } = {},
): Promise<ApplicationListRow[]> {
  await ensureDatabase();
  const branches = filteredBranchIds(user, filters.branchId);
  const applications = await getDb().membershipApplication.findMany({
    where: {
      archivedAt: null,
      person: { archivedAt: null, ...candidateSearch(filters.query) },
      ...(branches ? { branchId: { in: branches } } : {}),
      ...(filters.status ? { status: filters.status } : {}),
    },
    include: { person: true, branch: true },
    orderBy: [{ submittedAt: "desc" }, { id: "asc" }],
    ...(filters.status ? { take: limit, skip: filters.offset } : {}),
  });
  const priority: Record<string, number> = { awaiting_review: 0, reserve: 1 };
  return applications
    .sort((left, right) => (priority[left.status] ?? 2) - (priority[right.status] ?? 2) || right.submittedAt.getTime() - left.submittedAt.getTime())
    .slice(0, limit)
    .map((application) => ({
      id: application.id,
      fullName: application.person.fullName,
      email: application.person.email,
      cityDistrict: application.person.cityDistrict,
      workplace: application.person.workplace,
      position: application.person.position,
      status: application.status,
      submittedAt: application.submittedAt.toISOString(),
      branchId: application.branchId,
      branchName: application.branch.name,
    }));
}

export interface ApplicationDetail extends ApplicationListRow {
  personId: string;
  birthDate: string | null;
  birthYear: number | null;
  phone: string;
  education: string | null;
  educationLevelCode: string | null;
  educationInstitution: string | null;
  educationProgram: string | null;
  professionalExperience: string | null;
  mathSpecialization: string | null;
  achievements: string | null;
  joiningPurpose: string | null;
  biography: string | null;
  decisionReason: string | null;
  reviewedAt: string | null;
  source: string;
}

export async function getApplicationDetail(user: AppUser, id: string) {
  await ensureDatabase();
  const branches = scopedBranchIds(user);
  const application = await getDb().membershipApplication.findFirst({
    where: { id, archivedAt: null, ...(branches ? { branchId: { in: branches } } : {}) },
    include: {
      person: true,
      branch: true,
      documents: { where: { archivedAt: null }, orderBy: { createdAt: "asc" } },
      notes: {
        where: { archivedAt: null, ...(isFullAccess(user) ? {} : { visibility: "branch" }) },
        include: { author: { include: { profile: true } } },
        orderBy: { createdAt: "desc" },
      },
      statusHistory: {
        include: { changer: { include: { profile: true } } },
        orderBy: { createdAt: "desc" },
      },
    },
  });
  if (!application) return null;

  const detail: ApplicationDetail = {
    id: application.id,
    personId: application.personId,
    fullName: application.person.fullName,
    birthDate: date(application.person.birthDate),
    birthYear: application.person.birthYear,
    email: application.person.email,
    phone: application.person.phone,
    cityDistrict: application.person.cityDistrict,
    workplace: application.person.workplace,
    position: application.person.position,
    education: application.person.education,
    educationLevelCode: application.person.educationLevelCode,
    educationInstitution: application.person.educationInstitution,
    educationProgram: application.person.educationProgram,
    professionalExperience: application.person.professionalExperience,
    mathSpecialization: application.person.mathSpecialization,
    achievements: application.person.achievements,
    joiningPurpose: application.joiningPurpose,
    biography: application.person.biography,
    status: application.status,
    submittedAt: application.submittedAt.toISOString(),
    reviewedAt: date(application.reviewedAt),
    decisionReason: application.decisionReason,
    source: application.source,
    branchId: application.branchId,
    branchName: application.branch.name,
  };

  return {
    application: detail,
    documents: application.documents.map((document) => ({ id: document.id, originalName: document.originalName, mimeType: document.mimeType, sizeBytes: document.sizeBytes, status: document.status, createdAt: document.createdAt.toISOString() })),
    notes: application.notes.map((note) => ({ id: note.id, note: note.note, visibility: note.visibility, createdAt: note.createdAt.toISOString(), authorName: note.author.profile?.fullName ?? note.author.email })),
    history: application.statusHistory.map((history) => ({
      previousStatus: history.previousStatus,
      newStatus: history.newStatus,
      reason: history.reason,
      visibility: history.visibility,
      createdAt: history.createdAt.toISOString(),
      actorName: history.changer?.profile?.fullName ?? history.changer?.email ?? "Жүйе",
    })),
  };
}

export interface MemberSearchFilters {
  categoryId?: string;
  branchId?: string;
  membershipStatus?: string;
  query?: string;
  workplace?: string;
  position?: string;
  cityDistrict?: string;
  minimumAge?: number;
  ageUnder?: number;
}

function ageCutoff(age: number) {
  const today = new Date();
  return new Date(Date.UTC(today.getUTCFullYear() - age, today.getUTCMonth(), today.getUTCDate()));
}

function searchVariants(value: string) {
  const lower = value.toLocaleLowerCase("kk-KZ");
  const upper = value.toLocaleUpperCase("kk-KZ");
  const title = lower ? `${lower[0].toLocaleUpperCase("kk-KZ")}${lower.slice(1)}` : lower;
  return [...new Set([value, lower, upper, title])];
}

export async function listMembers(user: AppUser, filters: MemberSearchFilters = {}, limit = 500, offset = 0) {
  await ensureDatabase();
  const branches = filteredBranchIds(user, filters.branchId);
  const query = filters.query?.trim().slice(0, 120);
  const workplace = filters.workplace?.trim().slice(0, 120);
  const position = filters.position?.trim().slice(0, 120);
  const cityDistrict = filters.cityDistrict?.trim().slice(0, 120);
  const minimumAge = filters.minimumAge && filters.minimumAge >= 18 && filters.minimumAge <= 100 ? filters.minimumAge : undefined;
  const ageUnder = filters.ageUnder && filters.ageUnder >= 19 && filters.ageUnder <= 101 ? filters.ageUnder : undefined;
  const birthDate = minimumAge || ageUnder ? {
    ...(minimumAge ? { lte: ageCutoff(minimumAge) } : {}),
    ...(ageUnder ? { gt: ageCutoff(ageUnder) } : {}),
  } : undefined;
  const textFilters: Prisma.PersonProfileWhereInput[] = [];
  if (workplace) textFilters.push({ OR: searchVariants(workplace).map((value) => ({ workplace: { contains: value, mode: "insensitive" } })) });
  if (position) textFilters.push({ OR: searchVariants(position).map((value) => ({ position: { contains: value, mode: "insensitive" } })) });
  if (cityDistrict) textFilters.push({ OR: searchVariants(cityDistrict).map((value) => ({ cityDistrict: { contains: value, mode: "insensitive" } })) });
  if (query) {
    const variants = searchVariants(query);
    textFilters.push({ OR: variants.flatMap((value) => [
      { fullName: { contains: value, mode: "insensitive" as const } },
      { workplace: { contains: value, mode: "insensitive" as const } },
      { position: { contains: value, mode: "insensitive" as const } },
      { cityDistrict: { contains: value, mode: "insensitive" as const } },
      { mathSpecialization: { contains: value, mode: "insensitive" as const } },
      { educationInstitution: { contains: value, mode: "insensitive" as const } },
    ]) });
  }
  const profiles = await getDb().personProfile.findMany({
    where: {
      archivedAt: null,
      membershipStatus: "member",
      ...(branches ? { branchId: { in: branches } } : {}),
      ...(filters.categoryId ? { professionalCategories: { some: { categoryId: filters.categoryId, removedAt: null } } } : {}),
      ...(birthDate ? { birthDate } : {}),
      ...(textFilters.length ? { AND: textFilters } : {}),
    },
    include: {
      branch: true,
      professionalCategories: {
        where: { removedAt: null },
        include: { category: true },
        orderBy: { category: { sortOrder: "asc" } },
      },
    },
    orderBy: [{ fullName: "asc" }, { id: "asc" }],
    skip: offset,
    take: limit,
  });
  return profiles.map((profile) => ({
    id: profile.id,
    userId: profile.userId,
    fullName: profile.fullName,
    email: profile.email,
    phone: profile.phone,
    birthDate: date(profile.birthDate),
    birthYear: profile.birthYear,
    cityDistrict: profile.cityDistrict,
    workplace: profile.workplace,
    position: profile.position,
    mathSpecialization: profile.mathSpecialization,
    membershipStatus: profile.membershipStatus,
    membershipStartedAt: date(profile.membershipStartedAt),
    branchId: profile.branchId,
    branchName: profile.branch?.name ?? null,
    professionalCategories: profile.professionalCategories.map((assignment) => ({
      id: assignment.category.id,
      name: assignment.category.name,
      status: assignment.category.status,
    })),
  }));
}

export async function getMemberDetail(user: AppUser, id: string) {
  await ensureDatabase();
  const branches = scopedBranchIds(user);
  const profile = await getDb().personProfile.findFirst({
    where: { id, archivedAt: null, membershipStatus: { not: "rejected" }, ...(branches ? { branchId: { in: branches } } : {}) },
    include: {
      user: { select: { id: true, emailVerifiedAt: true, status: true, lastLoginAt: true, createdAt: true } },
      branch: true,
      applications: { where: { archivedAt: null }, orderBy: { submittedAt: "desc" } },
      documents: { where: { archivedAt: null }, orderBy: { createdAt: "desc" } },
      statusHistory: {
        include: { changer: { include: { profile: true } } },
        orderBy: { createdAt: "desc" },
      },
      professionalCategories: {
        where: { removedAt: null },
        include: { category: true },
        orderBy: { category: { sortOrder: "asc" } },
      },
      departmentAssignments: {
        where: { endedAt: null, department: { archivedAt: null } },
        include: { department: true },
        orderBy: { assignedAt: "asc" },
      },
      activities: {
        include: {
          event: { select: { id: true, slug: true, title: true, startAt: true, status: true } },
          project: { select: { id: true, title: true, status: true } },
        },
        orderBy: { occurredAt: "desc" },
      },
    },
  });
  if (!profile) return null;
  return {
    id: profile.id,
    userId: profile.userId,
    fullName: profile.fullName,
    surname: profile.surname,
    givenName: profile.givenName,
    patronymic: profile.patronymic,
    birthDate: date(profile.birthDate),
    birthYear: profile.birthYear,
    regionCode: profile.regionCode,
    cityDistrict: profile.cityDistrict,
    phone: profile.phone,
    email: profile.email,
    workplace: profile.workplace,
    position: profile.position,
    education: profile.education,
    educationLevelCode: profile.educationLevelCode,
    educationInstitution: profile.educationInstitution,
    educationProgram: profile.educationProgram,
    professionalExperience: profile.professionalExperience,
    mathSpecialization: profile.mathSpecialization,
    achievements: profile.achievements,
    biography: profile.biography,
    membershipStatus: profile.membershipStatus,
    membershipStartedAt: date(profile.membershipStartedAt),
    branchId: profile.branchId,
    branchName: profile.branch?.name ?? null,
    account: profile.user ? {
      status: profile.user.status,
      emailVerifiedAt: date(profile.user.emailVerifiedAt),
      lastLoginAt: date(profile.user.lastLoginAt),
      createdAt: profile.user.createdAt.toISOString(),
    } : null,
    applications: profile.applications.map((application) => ({
      id: application.id,
      status: application.status,
      submittedAt: application.submittedAt.toISOString(),
    })),
    documents: profile.documents.map((document) => ({
      id: document.id,
      originalName: document.originalName,
      mimeType: document.mimeType,
      sizeBytes: document.sizeBytes,
      status: document.status,
      applicationId: document.applicationId,
      createdAt: document.createdAt.toISOString(),
    })),
    history: profile.statusHistory.map((entry) => ({
      previousStatus: entry.previousStatus,
      newStatus: entry.newStatus,
      reason: entry.reason,
      createdAt: entry.createdAt.toISOString(),
      actorName: entry.changer?.profile?.fullName ?? entry.changer?.email ?? "Жүйе",
    })),
    professionalCategories: profile.professionalCategories.map((assignment) => ({
      id: assignment.category.id,
      name: assignment.category.name,
      status: assignment.category.status,
    })),
    departments: profile.departmentAssignments.map((assignment) => assignment.department.nameKk),
    activities: profile.activities.map((activity) => ({
      id: activity.id, title: activity.title, description: activity.description, occurredAt: activity.occurredAt.toISOString(),
      status: activity.status, activityType: activity.activityType,
      eventId: activity.eventId, eventSlug: activity.event?.slug ?? null, eventStatus: activity.event?.status ?? null,
      projectId: activity.projectId, projectStatus: activity.project?.status ?? null,
    })),
  };
}

export async function getOwnProfile(user: AppUser) {
  await ensureDatabase();
  const profile = await getDb().personProfile.findFirst({
    where: { id: user.profileId, archivedAt: null },
    include: {
      branch: true,
      documents: { where: { status: { in: ["active", "removal_requested"] }, archivedAt: null }, orderBy: { createdAt: "asc" } },
      statusHistory: { where: { visibility: "member" }, orderBy: { createdAt: "asc" } },
      professionalCategories: {
        where: { removedAt: null },
        include: { category: true },
        orderBy: { category: { sortOrder: "asc" } },
      },
      activities: {
        where: { status: "ACTIVE" },
        include: {
          event: { select: { slug: true, title: true, startAt: true, status: true } },
          project: { select: { id: true, title: true, status: true } },
        },
        orderBy: { occurredAt: "desc" },
      },
      eventRegistrations: {
        where: { registrationStatus: "REGISTERED" },
        include: { event: { select: { slug: true, title: true, startAt: true, status: true } }, attendance: true, seatingUnit: true },
        orderBy: { registeredAt: "desc" },
      },
    },
  });
  if (!profile) return null;
  return {
    id: profile.id,
    full_name: profile.fullName,
    surname: profile.surname,
    given_name: profile.givenName,
    patronymic: profile.patronymic,
    birth_date: date(profile.birthDate),
    birth_year: profile.birthYear,
    region_code: profile.regionCode,
    city_district: profile.cityDistrict,
    phone: profile.phone,
    email: profile.email,
    workplace: profile.workplace,
    position: profile.position,
    education: profile.education,
    education_level_code: profile.educationLevelCode,
    education_institution: profile.educationInstitution,
    education_program: profile.educationProgram,
    professional_experience: profile.professionalExperience,
    math_specialization: profile.mathSpecialization,
    achievements: profile.achievements,
    biography: profile.biography,
    membership_status: profile.membershipStatus,
    membership_started_at: date(profile.membershipStartedAt),
    branchName: profile.branch?.name ?? null,
    professionalCategories: profile.professionalCategories.map((assignment) => ({
      id: assignment.category.id,
      name: assignment.category.name,
      status: assignment.category.status,
    })),
    activities: profile.activities.map((activity) => ({
      id: activity.id, title: activity.title, description: activity.description, occurredAt: activity.occurredAt.toISOString(),
      activityType: activity.activityType,
      eventSlug: activity.event?.slug ?? null, eventStatus: activity.event?.status ?? null,
      projectId: activity.projectId, projectStatus: activity.project?.status ?? null,
    })),
    eventRegistrations: profile.eventRegistrations.map((registration) => ({
      id: registration.id, eventTitle: registration.event.title, eventSlug: registration.event.slug,
      startAt: registration.event.startAt.toISOString(), eventStatus: registration.event.status,
      attendanceStatus: registration.attendance?.status ?? "PENDING",
      seat: registration.seatingUnit ? `${registration.seatingUnit.label}-${registration.seatNumber}` : null,
    })),
    documents: profile.documents.map((document) => ({
      id: document.id,
      originalName: document.originalName,
      mimeType: document.mimeType,
      sizeBytes: document.sizeBytes,
      status: document.status,
      applicationId: document.applicationId,
      draftId: document.draftId,
      createdAt: document.createdAt.toISOString(),
    })),
    visibleHistory: profile.statusHistory.map((history) => ({ newStatus: history.newStatus, createdAt: history.createdAt.toISOString() })),
  };
}

export async function listBranches(user?: AppUser) {
  await ensureDatabase();
  const scopedIds = user && !isFullAccess(user) ? branchScopeIds(user) : null;
  return queryDatabase<{
    id: string; name: string; regionCode: string; regionName: string; status: string;
    directorName: string | null; memberCount: number; applicantCount: number; reserveCount: number;
  }>(`
    SELECT b.id, b.name, b.region_code AS "regionCode", b.region_name AS "regionName", b.status,
      d.full_name AS "directorName", COALESCE(t.members, 0)::int AS "memberCount",
      COALESCE(t.applicants, 0)::int AS "applicantCount", COALESCE(t.reserve, 0)::int AS "reserveCount"
    FROM branches b LEFT JOIN person_profiles d ON d.id = b.director_profile_id
    LEFT JOIN (
      SELECT branch_id, count(*) FILTER (WHERE membership_status = 'member') AS members,
        count(*) FILTER (WHERE membership_status = 'applicant') AS applicants,
        count(*) FILTER (WHERE membership_status = 'reserve') AS reserve
      FROM person_profiles WHERE archived_at IS NULL AND branch_id IS NOT NULL
        AND ($1::text[] IS NULL OR branch_id = ANY($1)) GROUP BY branch_id
    ) t ON t.branch_id = b.id
    WHERE b.archived_at IS NULL AND ($1::text[] IS NULL OR b.id = ANY($1)) ORDER BY b.region_name
  `, [scopedIds]);
}

export async function listDocumentRemovalRequests() {
  await ensureDatabase();
  const database = getDb();
  const documents = await database.uploadedDocument.findMany({
    where: { status: "removal_requested", archivedAt: null },
    include: { owner: { include: { branch: true } }, application: true },
    orderBy: { updatedAt: "asc" },
  });
  const audits = documents.length ? await database.auditLog.findMany({
    where: { actionType: "document.removal_requested", targetEntity: "uploaded_document", targetEntityId: { in: documents.map((document) => document.id) } },
    orderBy: { createdAt: "desc" },
  }) : [];
  return documents.map((document) => ({
    id: document.id,
    originalName: document.originalName,
    mimeType: document.mimeType,
    sizeBytes: document.sizeBytes,
    requestedAt: document.updatedAt.toISOString(),
    ownerPersonId: document.ownerPersonId,
    ownerName: document.owner.fullName,
    ownerEmail: document.owner.email,
    branchName: document.owner.branch?.name ?? null,
    applicationId: document.applicationId,
    reason: audits.find((audit) => audit.targetEntityId === document.id)?.reason ?? null,
  }));
}

export async function listProfessionalProfiles(user: AppUser, filters: { q?: string; categoryId?: string; branchId?: string } = {}) {
  await ensureDatabase();
  const nationwide = isNationwideProfessionalAccess(user);
  const departmentIds = departmentScopeIds(user);
  const profiles = await getDb().personProfile.findMany({
    where: {
      ...(filters.q ? { OR: searchVariants(filters.q).map(value => ({ fullName: { contains: value, mode: "insensitive" as const } })) } : {}),
      membershipStatus: "member",
      archivedAt: null,
      ...(filters.branchId ? { branchId: filters.branchId } : {}),
      ...(filters.categoryId ? { professionalCategories: { some: { categoryId: filters.categoryId, removedAt: null } } } : {}),
      ...(nationwide ? {} : {
        departmentAssignments: {
          some: { departmentId: { in: departmentIds }, endedAt: null, department: { archivedAt: null } },
        },
      }),
    },
    include: {
      branch: { select: { regionName: true } },
      departmentAssignments: {
        where: {
          endedAt: null,
          department: { archivedAt: null },
          ...(nationwide ? {} : { departmentId: { in: departmentIds } }),
        },
        include: { department: { select: { id: true, nameKk: true } } },
      },
      professionalCategories: {
        where: { removedAt: null },
        include: { category: true },
        orderBy: { category: { sortOrder: "asc" } },
      },
    },
    orderBy: { fullName: "asc" },
  });
  return profiles.map((profile) => ({
    id: profile.id,
    fullName: profile.fullName,
    workplace: profile.workplace,
    position: profile.position,
    specialization: profile.mathSpecialization,
    regionName: profile.branch?.regionName ?? null,
    departments: profile.departmentAssignments.map((assignment) => assignment.department.nameKk),
    professionalCategories: profile.professionalCategories.map((assignment) => ({
      id: assignment.category.id,
      name: assignment.category.name,
      status: assignment.category.status,
    })),
  }));
}

export async function listProfessionalCategories(options: { activeOnly?: boolean } = {}) {
  await ensureDatabase();
  const rows = await getDb().professionalCategory.findMany({
    where: options.activeOnly ? { status: "active" } : undefined,
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  return rows.map((category) => ({
    id: category.id,
    name: category.name,
    description: category.description,
    sortOrder: category.sortOrder,
    status: category.status,
    createdAt: category.createdAt.toISOString(),
    updatedAt: category.updatedAt.toISOString(),
  }));
}

export async function getProfessionalCategoryAdminData() {
  await ensureDatabase();
  const rows = await getDb().professionalCategory.findMany({
    include: { assignments: { select: { personId: true, removedAt: true } } },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  return rows.map((category) => ({
    id: category.id,
    name: category.name,
    description: category.description,
    sortOrder: category.sortOrder,
    status: category.status,
    activeAssignmentCount: category.assignments.filter((assignment) => assignment.removedAt === null).length,
    historicalPersonCount: new Set(category.assignments.map((assignment) => assignment.personId)).size,
    createdAt: category.createdAt.toISOString(),
    updatedAt: category.updatedAt.toISOString(),
  }));
}

export async function listAuditLogs(limit = 80, filters: { q?: string; from?: Date; until?: Date; skip?: number } = {}) {
  await ensureDatabase();
  if (!filters.q && !filters.from && !filters.until && !filters.skip) {
    return queryDatabase<{
      id: string; actionType: string; targetEntity: string; targetEntityId: string;
      previousValue: string | null; newValue: string | null; reason: string | null;
      ipAddress: string | null; sessionId: string | null; createdAt: string; actorName: string | null;
    }>(`
      SELECT a.id, a.action_type AS "actionType", a.target_entity AS "targetEntity",
        a.target_entity_id AS "targetEntityId", a.previous_value AS "previousValue", a.new_value AS "newValue",
        a.reason, a.ip_address AS "ipAddress", a.session_id AS "sessionId",
        to_char(a.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt", p.full_name AS "actorName"
      FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id LEFT JOIN person_profiles p ON p.user_id = u.id
      ORDER BY a.created_at DESC, a.id DESC LIMIT $1
    `, [limit]);
  }
  const logs = await getDb().auditLog.findMany({
    where: {
      createdAt: { gte: filters.from, lt: filters.until },
      ...(filters.q ? { OR: [
        { actionType: { contains: filters.q, mode: "insensitive" } },
        { targetEntity: { contains: filters.q, mode: "insensitive" } },
        { targetEntityId: { contains: filters.q, mode: "insensitive" } },
        { reason: { contains: filters.q, mode: "insensitive" } },
        { actor: { profile: { fullName: { contains: filters.q, mode: "insensitive" } } } },
      ] } : {}),
    },
    skip: filters.skip ?? 0,
    include: { actor: { include: { profile: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
  });
  return logs.map((log) => ({
    id: log.id,
    actionType: log.actionType,
    targetEntity: log.targetEntity,
    targetEntityId: log.targetEntityId,
    previousValue: log.previousValue,
    newValue: log.newValue,
    reason: log.reason,
    ipAddress: log.ipAddress,
    sessionId: log.sessionId,
    createdAt: log.createdAt.toISOString(),
    actorName: log.actor?.profile?.fullName ?? null,
  }));
}

interface AccessDirectory {
  users: Array<{ id: string; personId: string; email: string; fullName: string; membershipStatus: string; branchId: string | null; branchName: string | null }>;
  assignments: Array<{ id: string; userId: string; slug: string; nameKk: string; scopeType: string; scopeId: string | null }>;
  roles: Array<{ id: string; slug: string; nameKk: string; accessLevel: string }>;
  departments: Array<{ id: string; nameKk: string; unitType: string; parentId: string | null; parentName: string | null; description: string | null; sortOrder: number; activeChildCount: number; activeMemberCount: number; activeRoleCount: number }>;
  departmentAssignments: Array<{ id: string; personId: string; departmentId: string; departmentName: string }>;
}

export async function listUsersAndRoles(): Promise<AccessDirectory> {
  await ensureDatabase();
  const [row] = await queryDatabase<{ data: AccessDirectory }>(`
    SELECT jsonb_build_object(
      'users', (SELECT COALESCE(jsonb_agg(rows), '[]'::jsonb) FROM (
        SELECT u.id, p.id AS "personId", u.email, p.full_name AS "fullName", p.membership_status AS "membershipStatus",
          p.branch_id AS "branchId", b.name AS "branchName"
        FROM users u JOIN person_profiles p ON p.user_id = u.id LEFT JOIN branches b ON b.id = p.branch_id
        WHERE u.archived_at IS NULL ORDER BY p.full_name
      ) rows),
      'assignments', (SELECT COALESCE(jsonb_agg(rows), '[]'::jsonb) FROM (
        SELECT ur.id, ur.user_id AS "userId", r.slug, r.name_kk AS "nameKk", ur.scope_type AS "scopeType", ur.scope_id AS "scopeId"
        FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.revoked_at IS NULL ORDER BY r.name_kk
      ) rows),
      'roles', (SELECT COALESCE(jsonb_agg(rows), '[]'::jsonb) FROM (
        SELECT id, slug, name_kk AS "nameKk", access_level AS "accessLevel" FROM roles ORDER BY access_level, name_kk
      ) rows),
      'departments', (SELECT COALESCE(jsonb_agg(rows), '[]'::jsonb) FROM (
        SELECT d.id, d.name_kk AS "nameKk", d.unit_type AS "unitType", d.parent_id AS "parentId", p.name_kk AS "parentName", d.description, d.sort_order AS "sortOrder",
          (SELECT count(*)::int FROM departments c WHERE c.parent_id = d.id AND c.archived_at IS NULL) AS "activeChildCount",
          (SELECT count(*)::int FROM person_department_assignments a WHERE a.department_id = d.id AND a.ended_at IS NULL) AS "activeMemberCount",
          (SELECT count(*)::int FROM user_roles ur WHERE ur.scope_type = 'department' AND ur.scope_id = d.id AND ur.revoked_at IS NULL) AS "activeRoleCount"
        FROM departments d LEFT JOIN departments p ON p.id = d.parent_id WHERE d.archived_at IS NULL ORDER BY d.sort_order, d.name_kk
      ) rows),
      'departmentAssignments', (SELECT COALESCE(jsonb_agg(rows), '[]'::jsonb) FROM (
        SELECT a.id, a.person_id AS "personId", a.department_id AS "departmentId", d.name_kk AS "departmentName"
        FROM person_department_assignments a JOIN departments d ON d.id = a.department_id WHERE a.ended_at IS NULL ORDER BY a.assigned_at
      ) rows)
    ) AS data
  `);
  return row.data;
}

export async function getPublicContentValues(): Promise<PublicContentValues> {
  await ensureDatabase();
  const values = defaultPublicContent();
  const rows = await queryDatabase<{ key: string; value: string; updatedBy: string | null }>('SELECT key, value, updated_by AS "updatedBy" FROM public_content');
  for (const row of rows) {
    const key = row.key as keyof PublicContentValues;
    if (key in values) values[key] = displayedContentValue(key, row);
  }
  return values;
}

export async function recordAudit(input: {
  actorUserId?: string | null;
  actionType: string;
  targetEntity: string;
  targetEntityId: string;
  previousValue?: unknown;
  newValue?: unknown;
  reason?: string | null;
  ipAddress?: string | null;
  sessionId?: string | null;
}) {
  await ensureDatabase();
  await getDb().auditLog.create({
    data: {
      id: crypto.randomUUID(),
      actorUserId: input.actorUserId ?? null,
      actionType: input.actionType,
      targetEntity: input.targetEntity,
      targetEntityId: input.targetEntityId,
      previousValue: input.previousValue === undefined ? null : JSON.stringify(input.previousValue),
      newValue: input.newValue === undefined ? null : JSON.stringify(input.newValue),
      reason: input.reason ?? null,
      ipAddress: input.ipAddress ?? null,
      sessionId: input.sessionId ?? null,
      createdAt: new Date(),
    },
  });
}

export async function checkRateLimit(key: string, limit: number, windowSeconds: number) {
  await ensureDatabase();
  const now = Math.floor(Date.now() / 1000);
  const rows = await getDb().$queryRaw<Array<{ count: number }>>(Prisma.sql`
    INSERT INTO "rate_limits" ("key", "window_start", "count")
    VALUES (${key}, ${now}, 1)
    ON CONFLICT ("key") DO UPDATE SET
      "window_start" = CASE
        WHEN EXCLUDED."window_start" - "rate_limits"."window_start" >= ${windowSeconds}
        THEN EXCLUDED."window_start" ELSE "rate_limits"."window_start" END,
      "count" = CASE
        WHEN EXCLUDED."window_start" - "rate_limits"."window_start" >= ${windowSeconds}
        THEN 1 ELSE "rate_limits"."count" + 1 END
    RETURNING "count"
  `);
  return (rows[0]?.count ?? limit + 1) <= limit;
}
