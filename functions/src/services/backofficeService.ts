import * as admin from 'firebase-admin';

function chunkArray<T>(values: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += chunkSize) {
    chunks.push(values.slice(index, index + chunkSize));
  }
  return chunks;
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? (value as unknown[]).map((item) => String(item))
    : [];
}

export type BackofficeUserAccessContext = {
  userId: string;
  exists: boolean;
  isUserAdmin: boolean;
  userCompanyId: string;
  userCompanyIds: Set<string>;
};

export function normalizeFirestoreDate(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (value && typeof value === 'object' && 'toDate' in value) {
    const withToDate = value as { toDate: () => Date };
    return withToDate.toDate().toISOString();
  }

  return '';
}

export async function loadBackofficeUserAccessContext(
  db: admin.firestore.Firestore,
  userId: string
): Promise<BackofficeUserAccessContext> {
  const userDoc = await db.collection('users').doc(userId).get();
  const userData = userDoc.exists
    ? (userDoc.data() as Record<string, unknown>)
    : null;

  return {
    userId,
    exists: userData !== null,
    isUserAdmin: userData !== null && (userData.role === 'ADMIN' || userData.isAdmin === true),
    userCompanyId: userData ? String(userData.companyId || '') : '',
    userCompanyIds: new Set(userData ? toStringArray(userData.companyIds) : []),
  };
}

export function backofficeUserHasCompanyAccessFromData(
  context: BackofficeUserAccessContext,
  companyId: string,
  companyData: Record<string, unknown> | null | undefined
): boolean {
  if (!companyData) {
    return false;
  }

  const createdBy = String(companyData.createdBy || '');
  const authorizedUsers = toStringArray(companyData.authorizedUsers);
  const admins = toStringArray(companyData.admins);

  const hasDirectCompanyAccess =
    (createdBy && createdBy === context.userId) ||
    authorizedUsers.includes(context.userId) ||
    admins.includes(context.userId);

  if (hasDirectCompanyAccess) {
    return true;
  }

  if (!context.exists) {
    return false;
  }

  return (
    context.isUserAdmin ||
    (context.userCompanyId !== '' && context.userCompanyId === companyId) ||
    context.userCompanyIds.has(companyId)
  );
}

export async function backofficeUserHasCompaniesAccess(
  db: admin.firestore.Firestore,
  userId: string,
  companyIds: string[]
): Promise<Map<string, boolean>> {
  const uniqueCompanyIds = Array.from(new Set(companyIds.filter(Boolean)));
  const accessByCompanyId = new Map<string, boolean>();

  if (uniqueCompanyIds.length === 0) {
    return accessByCompanyId;
  }

  for (const companyId of uniqueCompanyIds) {
    accessByCompanyId.set(companyId, false);
  }

  const accessContext = await loadBackofficeUserAccessContext(db, userId);

  for (const companyChunk of chunkArray(uniqueCompanyIds, 30)) {
    const companySnapshot = await db
      .collection('companies')
      .where('__name__', 'in', companyChunk)
      .get();

    for (const companyDoc of companySnapshot.docs) {
      const companyData = companyDoc.data() as Record<string, unknown>;
      const hasAccess = backofficeUserHasCompanyAccessFromData(accessContext, companyDoc.id, companyData);
      accessByCompanyId.set(companyDoc.id, hasAccess);
    }
  }

  return accessByCompanyId;
}

export async function backofficeUserHasCompanyAccess(
  db: admin.firestore.Firestore,
  userId: string,
  companyId: string
): Promise<boolean> {
  const accessByCompanyId = await backofficeUserHasCompaniesAccess(db, userId, [companyId]);
  return accessByCompanyId.get(companyId) === true;
}
