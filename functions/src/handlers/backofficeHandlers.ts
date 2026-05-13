import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import {
  BackofficeCompany,
  BackofficeEmployee,
  BackofficeEmployeeImportValidationResult,
  BackofficeEmployeeHistoryItem,
  BackofficeImportEmployee,
  BackofficePendingTransaction,
  BackofficePeriod,
  BackofficeCompanyContactInfo,
  BackofficeSaveCompanyRequest,
  BackofficeSavePeriodsRequest,
  BackofficeValidateEmployeesImportRequest,
  BackofficeTransactionFee,
  BackofficeUpdateTransactionStatusRequest,
} from '../models/Backoffice';
import {
  backofficeUserHasCompaniesAccess,
  backofficeUserHasCompanyAccess,
  backofficeUserHasCompanyAccessFromData,
  loadBackofficeUserAccessContext,
  normalizeFirestoreDate,
} from '../services/backofficeService';
import { getCollectionReportData } from '../services/reportService';
import { generateCollectionReportPDF } from '../services/pdfGeneratorService';
import { RequestMetrics, withRequestMetrics } from '../observability/requestMetrics';
import { logAudit, AuditAction } from '../observability/auditLogger';
import { getCancelWindowMinutes } from '../services/cancelWindowService';

dayjs.extend(utc);
dayjs.extend(timezone);
const DEFAULT_TZ = process.env.DEFAULT_TZ || 'America/Mazatlan';

type FirestoreDateLike = {
  toDate: () => Date;
};

function getCreatedAtMs(value: unknown): number | null {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }

  if (
    value
    && typeof value === 'object'
    && 'toDate' in value
    && typeof (value as FirestoreDateLike).toDate === 'function'
  ) {
    return (value as FirestoreDateLike).toDate().getTime();
  }

  return null;
}

function normalizeInternalApiKey(value: unknown): string {
  return String(value || '').trim();
}

function getConfiguredInternalApiKeys(): Set<string> {
  const configuredKeys = [
    process.env.BACKOFFICE_INTERNAL_API_KEY,
    process.env.EWA_FUNCTIONS_INTERNAL_API_KEY,
    process.env.INTERNAL_API_KEY,
  ]
    .map((value) => normalizeInternalApiKey(value))
    .filter((value) => value.length > 0);

  return new Set(configuredKeys);
}

function getBearerToken(headerValue: string): string {
  const normalizedHeader = headerValue.trim();
  if (!normalizedHeader.toLowerCase().startsWith('bearer ')) {
    return '';
  }

  return normalizedHeader.slice(7).trim();
}

function hasValidInternalApiKey(req: functions.https.Request): boolean {
  const configuredKeys = getConfiguredInternalApiKeys();
  if (configuredKeys.size === 0) {
    return false;
  }

  const receivedHeaderKey = normalizeInternalApiKey(req.header('x-internal-api-key'));
  const receivedAuthorization = normalizeInternalApiKey(req.header('authorization'));
  const receivedBearerToken = getBearerToken(receivedAuthorization);
  const receivedKey = receivedHeaderKey || receivedBearerToken;

  if (!receivedKey) {
    return false;
  }

  return configuredKeys.has(receivedKey);
}

type EmployeeAuthProvider = 'google' | 'apple' | 'unsupported';

type NormalizedImportEmployee = BackofficeImportEmployee & {
  normalizedRfc: string;
  normalizedNss: string;
  normalizedClabe: string;
  normalizedEmail: string;
  normalizedName: string;
  salary: number;
};

function chunkArray<T>(values: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += chunkSize) {
    chunks.push(values.slice(index, index + chunkSize));
  }
  return chunks;
}

type PaginationParams = {
  enabled: boolean;
  page: number;
  pageSize: number;
  offset: number;
};

type CompanyContactInfoInput = {
  contactName?: unknown;
  contactEmail?: unknown;
  contactPhone?: unknown;
};

type NormalizedCompanyContactInfo = {
  contactName: string;
  contactEmail: string;
  contactPhone: string;
};

function parsePaginationParams(rawPage: unknown, rawPageSize: unknown): PaginationParams {
  const hasPaginationInput = rawPage !== undefined || rawPageSize !== undefined;
  const parsedPage = Number(rawPage);
  const parsedPageSize = Number(rawPageSize);

  const page = Number.isFinite(parsedPage) && parsedPage > 0
    ? Math.floor(parsedPage)
    : 1;
  const pageSize = Number.isFinite(parsedPageSize) && parsedPageSize > 0
    ? Math.min(200, Math.floor(parsedPageSize))
    : 25;

  return {
    enabled: hasPaginationInput,
    page,
    pageSize,
    offset: (page - 1) * pageSize,
  };
}

function normalizeCompanyContactInfo(input: CompanyContactInfoInput): NormalizedCompanyContactInfo {
  return {
    contactName: String(input.contactName || '').trim(),
    contactEmail: String(input.contactEmail || '').trim(),
    contactPhone: String(input.contactPhone || '').trim(),
  };
}

function selectLatestCompanyContactInfo(
  docs: admin.firestore.QueryDocumentSnapshot[]
): NormalizedCompanyContactInfo {
  if (docs.length === 0) {
    return {
      contactName: '',
      contactEmail: '',
      contactPhone: '',
    };
  }

  const latestDoc = docs.reduce((latest, current) => {
    if (!latest) {
      return current;
    }

    const latestData = latest.data() as Record<string, unknown>;
    const currentData = current.data() as Record<string, unknown>;
    const latestTimestamp = Date.parse(String(latestData.updatedAt || latestData.createdAt || ''));
    const currentTimestamp = Date.parse(String(currentData.updatedAt || currentData.createdAt || ''));

    if (Number.isFinite(currentTimestamp) && (!Number.isFinite(latestTimestamp) || currentTimestamp > latestTimestamp)) {
      return current;
    }

    return latest;
  }, docs[0]);

  const latestData = latestDoc.data() as Record<string, unknown>;
  return normalizeCompanyContactInfo(latestData);
}

async function upsertCompanyContactInfo(params: {
  db: admin.firestore.Firestore;
  companyId: string;
  userId: string;
  contactInfo: CompanyContactInfoInput;
  metrics?: RequestMetrics;
}): Promise<NormalizedCompanyContactInfo> {
  const { db, companyId, userId, contactInfo, metrics } = params;
  const normalizedContactInfo = normalizeCompanyContactInfo(contactInfo);

  await db.collection('companies_contact_info').doc(companyId).set({
    companyId,
    ...normalizedContactInfo,
    updatedAt: new Date().toISOString(),
    updatedBy: userId,
  }, { merge: true });
  metrics?.incrementWrites();

  return normalizedContactInfo;
}

function normalizeImportEmployees(employees: BackofficeImportEmployee[]): NormalizedImportEmployee[] {
  return employees.map((employee) => ({
    ...employee,
    normalizedRfc: String(employee.rfc || '').trim().toUpperCase(),
    normalizedNss: String(employee.nss || '').replace(/-/g, '').trim(),
    normalizedClabe: String(employee.clabe || '').trim(),
    normalizedEmail: String(employee.email || '').trim().toLowerCase(),
    normalizedName: String(employee.nombreCompleto || '').trim(),
    salary: Number(employee.salarioNeto),
  }));
}

async function resolveCompanyNames(
  db: admin.firestore.Firestore,
  companyIds: string[],
  metrics: RequestMetrics,
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const uniqueCompanyIds = Array.from(new Set(companyIds.filter(Boolean)));

  for (const companyChunk of chunkArray(uniqueCompanyIds, 30)) {
    const snapshot = await db
      .collection('companies')
      .where('__name__', 'in', companyChunk)
      .get();
    metrics.incrementReads(snapshot.size);

    for (const companyDoc of snapshot.docs) {
      const companyData = companyDoc.data() as Record<string, unknown>;
      names.set(companyDoc.id, String(companyData.name || companyDoc.id));
    }
  }

  for (const companyId of uniqueCompanyIds) {
    if (!names.has(companyId)) {
      names.set(companyId, companyId);
    }
  }

  return names;
}

async function fetchDocumentsByIds(
  db: admin.firestore.Firestore,
  collectionName: string,
  ids: string[],
  metrics: RequestMetrics,
): Promise<Map<string, Record<string, unknown>>> {
  const documentsById = new Map<string, Record<string, unknown>>();
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));

  if (uniqueIds.length === 0) {
    return documentsById;
  }

  for (const idsChunk of chunkArray(uniqueIds, 30)) {
    const snapshot = await db
      .collection(collectionName)
      .where('__name__', 'in', idsChunk)
      .get();
    metrics.incrementReads(snapshot.size);

    for (const docSnap of snapshot.docs) {
      documentsById.set(docSnap.id, docSnap.data() as Record<string, unknown>);
    }
  }

  return documentsById;
}

async function evaluateEmployeeImportConflicts(params: {
  db: admin.firestore.Firestore;
  companyId: string;
  employees: NormalizedImportEmployee[];
  metrics: RequestMetrics;
}): Promise<BackofficeEmployeeImportValidationResult[]> {
  const { db, companyId, employees, metrics } = params;
  const uniqueRfcs = Array.from(new Set(employees.map((employee) => employee.normalizedRfc).filter(Boolean)));

  if (uniqueRfcs.length === 0) {
    return employees.map((employee, index) => ({
      row: index + 1,
      rfc: employee.normalizedRfc,
      status: 'OK_TO_CREATE',
    }));
  }

  const docsByRfc = new Map<string, Array<{ id: string; data: Record<string, unknown> }>>();

  for (const rfcChunk of chunkArray(uniqueRfcs, 30)) {
    const snapshot = await db
      .collection('employees')
      .where('rfc', 'in', rfcChunk)
      .get();
    metrics.incrementReads(snapshot.size);

    for (const employeeDoc of snapshot.docs) {
      const employeeData = employeeDoc.data() as Record<string, unknown>;
      const rfc = String(employeeData.rfc || '').trim().toUpperCase();
      if (!rfc) {
        continue;
      }

      const currentDocs = docsByRfc.get(rfc) || [];
      currentDocs.push({ id: employeeDoc.id, data: employeeData });
      docsByRfc.set(rfc, currentDocs);
    }
  }

  const companyIdsToResolve = new Set<string>();
  for (const docs of docsByRfc.values()) {
    for (const entry of docs) {
      const entryCompanyId = String(entry.data.companyId || '');
      if (entryCompanyId && entryCompanyId !== companyId) {
        companyIdsToResolve.add(entryCompanyId);
      }
    }
  }

  const companyNames = await resolveCompanyNames(db, Array.from(companyIdsToResolve), metrics);

  return employees.map((employee, index) => {
    const row = typeof employee.sourceRow === 'number' && employee.sourceRow > 0
      ? employee.sourceRow
      : index + 1;
    const currentRfcDocs = docsByRfc.get(employee.normalizedRfc) || [];
    const otherCompanyDocs = currentRfcDocs.filter((entry) => String(entry.data.companyId || '') !== companyId);
    const activeOtherCompanyDoc = otherCompanyDocs.find((entry) => entry.data.isActive !== false);

    if (activeOtherCompanyDoc) {
      const activeCompanyId = String(activeOtherCompanyDoc.data.companyId || '');
      return {
        row,
        rfc: employee.normalizedRfc,
        status: 'BLOCKED_ACTIVE_IN_OTHER_COMPANY',
        activeCompanyId,
        activeCompanyName: companyNames.get(activeCompanyId) || activeCompanyId,
      } as BackofficeEmployeeImportValidationResult;
    }

    const historyItems: BackofficeEmployeeHistoryItem[] = otherCompanyDocs.map((entry) => {
      const historyCompanyId = String(entry.data.companyId || '');
      return {
        companyId: historyCompanyId,
        companyName: companyNames.get(historyCompanyId) || historyCompanyId,
        deactivationReason: String(entry.data.deactivation_reason || ''),
      };
    });

    if (historyItems.length > 0) {
      return {
        row,
        rfc: employee.normalizedRfc,
        status: 'HAS_HISTORY_IN_OTHER_COMPANIES',
        history: historyItems,
      } as BackofficeEmployeeImportValidationResult;
    }

    return {
      row,
      rfc: employee.normalizedRfc,
      status: 'OK_TO_CREATE',
    } as BackofficeEmployeeImportValidationResult;
  });
}

function generateSubstrings(input: string): string[] {
  const normalized = input.trim().toLowerCase();
  const substrings: string[] = [];

  for (let first = 0; first < normalized.length; first += 1) {
    for (let second = first + 1; second <= normalized.length; second += 1) {
      substrings.push(normalized.substring(first, second));
    }
  }

  return Array.from(new Set(substrings));
}

function detectEmployeeProvider(email: string): EmployeeAuthProvider {
  const domain = email.trim().toLowerCase().split('@')[1] || '';

  if (domain === 'gmail.com') {
    return 'google';
  }

  if (domain === 'icloud.com' || domain === 'me.com' || domain === 'mac.com' || domain === 'privaterelay.appleid.com') {
    return 'apple';
  }

  return 'unsupported';
}

async function provisionOrDisableEmployeeUser(params: {
  email: string;
  fullName: string;
  companyId: string;
  isActive: boolean;
  metrics?: RequestMetrics;
}): Promise<void> {
  const { email, fullName, companyId, isActive, metrics } = params;
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) {
    return;
  }

  const provider = detectEmployeeProvider(normalizedEmail);
  if (provider === 'unsupported') {
    functions.logger.warn('Skipping user provisioning for unsupported provider domain', { email: normalizedEmail });
    return;
  }

  const auth = admin.auth();
  const usersCollection = admin.firestore().collection('users');

  let authUser: admin.auth.UserRecord | null = null;
  try {
    authUser = await auth.getUserByEmail(normalizedEmail);
  } catch (error) {
    const authError = error as { code?: string };
    if (authError.code !== 'auth/user-not-found') {
      throw error;
    }
  }

  if (!authUser && isActive) {
    authUser = await auth.createUser({
      email: normalizedEmail,
      displayName: fullName,
      disabled: false,
    });
  }

  if (!authUser) {
    return;
  }

  if (isActive) {
    await auth.updateUser(authUser.uid, {
      disabled: false,
      displayName: fullName,
    });

    const userDoc = await usersCollection.doc(authUser.uid).get();
    metrics?.incrementReads();
    const previousCompanyIds = userDoc.exists
      ? (Array.isArray((userDoc.data() as Record<string, unknown>).companyIds)
        ? ((userDoc.data() as Record<string, unknown>).companyIds as unknown[]).map((value) => String(value))
        : [])
      : [];

    const mergedCompanyIds = Array.from(new Set([...previousCompanyIds, companyId]));

    await usersCollection.doc(authUser.uid).set({
      email: normalizedEmail,
      role: 'EMPLOYEE',
      isAdmin: false,
      isActive: true,
      companyId,
      companyIds: mergedCompanyIds,
      providerHint: provider,
      updatedAt: new Date().toISOString(),
    }, { merge: true });
    metrics?.incrementWrites();

    return;
  }

  await auth.updateUser(authUser.uid, {
    disabled: true,
  });

  await usersCollection.doc(authUser.uid).set({
    isActive: false,
    updatedAt: new Date().toISOString(),
  }, { merge: true });
  metrics?.incrementWrites();
}

export const backofficeGetPendingTransactions = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  const configuredKey = process.env.BACKOFFICE_INTERNAL_API_KEY;
  const receivedKey = req.header('x-internal-api-key');
  if (!configuredKey || !receivedKey || configuredKey !== receivedKey) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as {
    companyId?: string;
    userId?: string;
    page?: number;
    pageSize?: number;
  };

  const userId = body.userId;
  const companyId = body.companyId;
  const pagination = parsePaginationParams(body.page, body.pageSize);

  if (!userId) {
    res.status(400).json({ success: false, error: 'userId es requerido' });
    return;
  }

  try {
    const db = admin.firestore();
    let transactions: BackofficePendingTransaction[] = [];
    let totalTransactions = 0;

    if (companyId) {
      const hasAccess = await backofficeUserHasCompanyAccess(db, userId, companyId);
      metrics.incrementReads();
      if (!hasAccess) {
        res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
        return;
      }

      const scopedQuery = db
        .collection('transactions')
        .where('companyId', '==', companyId)
        .where('status', '==', 'REQUEST');

      if (pagination.enabled) {
        const totalSnapshot = await scopedQuery.count().get();
        metrics.incrementReads();
        totalTransactions = Number(totalSnapshot.data().count || 0);
      }

      const transactionsSnapshot = await (pagination.enabled
        ? scopedQuery.offset(pagination.offset).limit(pagination.pageSize).get()
        : scopedQuery.get());
      metrics.incrementReads(transactionsSnapshot.size);

      transactions = transactionsSnapshot.docs.map((docSnap) => {
        const data = docSnap.data() as Record<string, unknown>;
        return {
          id: docSnap.id,
          employeeId: String(data.employeeId || ''),
          companyId: String(data.companyId || ''),
          amount: Number(data.amount || 0),
          status: String(data.status || ''),
          periodId: String(data.periodId || ''),
          createdAt: normalizeFirestoreDate(data.createdAt),
        };
      });

      if (!pagination.enabled) {
        totalTransactions = transactions.length;
      }
    } else {
      const accessContext = await loadBackofficeUserAccessContext(db, userId);
      metrics.incrementReads();

      const allPendingQuery = db.collection('transactions').where('status', '==', 'REQUEST');

      if (accessContext.isUserAdmin) {
        if (pagination.enabled) {
          const totalSnapshot = await allPendingQuery.count().get();
          metrics.incrementReads();
          totalTransactions = Number(totalSnapshot.data().count || 0);
        }

        const transactionsSnapshot = await (pagination.enabled
          ? allPendingQuery.offset(pagination.offset).limit(pagination.pageSize).get()
          : allPendingQuery.get());
        metrics.incrementReads(transactionsSnapshot.size);

        transactions = transactionsSnapshot.docs.map((docSnap) => {
          const data = docSnap.data() as Record<string, unknown>;
          return {
            id: docSnap.id,
            employeeId: String(data.employeeId || ''),
            companyId: String(data.companyId || ''),
            amount: Number(data.amount || 0),
            status: String(data.status || ''),
            periodId: String(data.periodId || ''),
            createdAt: normalizeFirestoreDate(data.createdAt),
          };
        });

        if (!pagination.enabled) {
          totalTransactions = transactions.length;
        }
      } else {
        const transactionsSnapshot = await allPendingQuery.get();
        metrics.incrementReads(transactionsSnapshot.size);

        let filteredTransactions: BackofficePendingTransaction[] = transactionsSnapshot.docs.map((docSnap) => {
          const data = docSnap.data() as Record<string, unknown>;
          return {
            id: docSnap.id,
            employeeId: String(data.employeeId || ''),
            companyId: String(data.companyId || ''),
            amount: Number(data.amount || 0),
            status: String(data.status || ''),
            periodId: String(data.periodId || ''),
            createdAt: normalizeFirestoreDate(data.createdAt),
          };
        });

        const uniqueCompanyIds = Array.from(new Set(filteredTransactions.map((tx) => tx.companyId).filter(Boolean)));
        const companyAccessMap = await backofficeUserHasCompaniesAccess(db, userId, uniqueCompanyIds);
        metrics.incrementReads(uniqueCompanyIds.length);

        filteredTransactions = filteredTransactions.filter((tx) => companyAccessMap.get(tx.companyId) === true);
        totalTransactions = filteredTransactions.length;

        transactions = pagination.enabled
          ? filteredTransactions.slice(pagination.offset, pagination.offset + pagination.pageSize)
          : filteredTransactions;
      }
    }

    const feesByTransaction: Record<string, BackofficeTransactionFee | null> = {};
    const transactionIds = Array.from(new Set(transactions.map((tx) => tx.id).filter(Boolean)));
    const employeeIds = Array.from(new Set(transactions.map((tx) => tx.employeeId).filter(Boolean)));
    const companyIds = Array.from(new Set(transactions.map((tx) => tx.companyId).filter(Boolean)));
    const periodIds = Array.from(new Set(transactions.map((tx) => tx.periodId).filter(Boolean)));

    for (const transactionChunk of chunkArray(transactionIds, 30)) {
      const feeSnapshot = await db
        .collection('transactions_fees')
        .where('transactionId', 'in', transactionChunk)
        .get();
      metrics.incrementReads(feeSnapshot.size);

      for (const feeDoc of feeSnapshot.docs) {
        const feeData = feeDoc.data() as Record<string, unknown>;
        const feeTransactionId = String(feeData.transactionId || '');
        if (!feeTransactionId || Object.prototype.hasOwnProperty.call(feesByTransaction, feeTransactionId)) {
          continue;
        }

        feesByTransaction[feeTransactionId] = {
          id: feeDoc.id,
          transactionId: feeTransactionId,
          transactionFeeType: String(feeData.transactionFeeType || ''),
          transactionFeeAmount: feeData.transactionFeeAmount
            ? Number(feeData.transactionFeeAmount)
            : undefined,
          transactionFeePercentage: feeData.transactionFeePercentage
            ? Number(feeData.transactionFeePercentage)
            : undefined,
          amount: Number(feeData.amount || 0),
          status: String(feeData.status || ''),
        };
      }
    }

    for (const transactionId of transactionIds) {
      if (!Object.prototype.hasOwnProperty.call(feesByTransaction, transactionId)) {
        feesByTransaction[transactionId] = null;
      }
    }

    const [employeesById, companiesById, periodsById] = await Promise.all([
      fetchDocumentsByIds(db, 'employees', employeeIds, metrics),
      fetchDocumentsByIds(db, 'companies', companyIds, metrics),
      fetchDocumentsByIds(db, 'companies_periods', periodIds, metrics),
    ]);

    const employeeNames: Record<string, string> = {};
    const employeeClabes: Record<string, string> = {};
    const companyNames: Record<string, string> = {};
    const periods: Record<string, { startDate: string; endDate: string; cutoffDate: string; isActive: boolean }> = {};

    for (const employeeId of employeeIds) {
      const employeeData = employeesById.get(employeeId);
      if (!employeeData) {
        employeeNames[employeeId] = employeeId;
        employeeClabes[employeeId] = '';
        continue;
      }

      employeeNames[employeeId] = String(employeeData.nombreCompleto || employeeId);
      employeeClabes[employeeId] = String(employeeData.clabe || '');
    }

    for (const companyDocId of companyIds) {
      const companyData = companiesById.get(companyDocId);
      companyNames[companyDocId] = companyData
        ? String(companyData.name || companyDocId)
        : companyDocId;
    }

    for (const periodId of periodIds) {
      const periodData = periodsById.get(periodId);
      if (!periodData) {
        continue;
      }

      periods[periodId] = {
        startDate: normalizeFirestoreDate(periodData.startDate),
        endDate: normalizeFirestoreDate(periodData.endDate),
        cutoffDate: normalizeFirestoreDate(periodData.cutoffDate),
        isActive: periodData.isActive !== false,
      };
    }

    logAudit({
      functionName: 'backofficeGetPendingTransactions',
      action: AuditAction.BACKOFFICE_PENDING_TRANSACTIONS_LISTED,
      severity: 'INFO',
      userId: userId ?? undefined,
      companyId: companyId ?? undefined,
      details: { total: totalTransactions },
    });
    res.status(200).json({
      success: true,
      transactions,
      total: totalTransactions,
      page: pagination.enabled ? pagination.page : undefined,
      pageSize: pagination.enabled ? pagination.pageSize : undefined,
      feesByTransaction,
      employeeNames,
      employeeClabes,
      companyNames,
      periods,
    });
  } catch (error) {
    functions.logger.error('backofficeGetPendingTransactions error', { error });
    res.status(500).json({ success: false, error: 'Error al obtener transacciones pendientes' });
  }
}));

export const backofficeListEmployees = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  const configuredKey = process.env.BACKOFFICE_INTERNAL_API_KEY;
  const receivedKey = req.header('x-internal-api-key');
  if (!configuredKey || !receivedKey || configuredKey !== receivedKey) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as {
    companyId?: string;
    userId?: string;
    page?: number;
    pageSize?: number;
  };

  const companyId = body.companyId;
  const userId = body.userId;
  const pagination = parsePaginationParams(body.page, body.pageSize);

  if (!companyId || !userId) {
    res.status(400).json({ success: false, error: 'companyId y userId son requeridos' });
    return;
  }

  try {
    const db = admin.firestore();
    const hasAccess = await backofficeUserHasCompanyAccess(db, userId, companyId);
    metrics.incrementReads();
    if (!hasAccess) {
      res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
      return;
    }

    const employeesQuery = db
      .collection('employees')
      .where('companyId', '==', companyId)
      .where('isActive', '==', true);

    const snapshot = await (pagination.enabled
      ? employeesQuery.offset(pagination.offset).limit(pagination.pageSize).get()
      : employeesQuery.get());
    metrics.incrementReads(snapshot.size);

    const totalSnapshot = await employeesQuery.count().get();
    metrics.incrementReads();
    const totalEmployees = Number(totalSnapshot.data().count || 0);

    const employees: BackofficeEmployee[] = snapshot.docs.map((docSnap) => {
      const data = docSnap.data() as Record<string, unknown>;
      return {
        id: docSnap.id,
        rfc: String(data.rfc || ''),
        email: String(data.email || ''),
        nombreCompleto: String(data.nombreCompleto || ''),
        salarioNeto: Number(data.salarioNeto || 0),
        nss: String(data.nss || ''),
        clabe: String(data.clabe || ''),
        companyId: String(data.companyId || ''),
        isActive: data.isActive !== false,
      };
    });

    logAudit({
      functionName: 'backofficeListEmployees',
      action: AuditAction.BACKOFFICE_EMPLOYEES_LISTED,
      severity: 'INFO',
      userId: userId ?? undefined,
      companyId,
      details: { total: totalEmployees },
    });
    res.status(200).json({
      success: true,
      employees,
      total: totalEmployees,
      page: pagination.enabled ? pagination.page : undefined,
      pageSize: pagination.enabled ? pagination.pageSize : undefined,
    });
  } catch (error) {
    functions.logger.error('backofficeListEmployees error', { error });
    res.status(500).json({ success: false, error: 'Error al obtener empleados' });
  }
}));

export const backofficeListCompanies = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  const configuredKey = process.env.BACKOFFICE_INTERNAL_API_KEY;
  const receivedKey = req.header('x-internal-api-key');
  if (!configuredKey || !receivedKey || configuredKey !== receivedKey) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as {
    userId?: string;
    page?: number;
    pageSize?: number;
  };

  const userId = body.userId;
  const pagination = parsePaginationParams(body.page, body.pageSize);
  if (!userId) {
    res.status(400).json({ success: false, error: 'userId es requerido' });
    return;
  }

  try {
    const db = admin.firestore();
    const accessContext = await loadBackofficeUserAccessContext(db, userId);
    metrics.incrementReads();

    const companiesQuery = db
      .collection('companies')
      .where('isActive', '==', true)
      .orderBy('name');

    const mapCompany = (docSnap: admin.firestore.QueryDocumentSnapshot): BackofficeCompany => {
      const data = docSnap.data() as Record<string, unknown>;
      const transactionFeeTypeRaw = data.transactionFeeType ?? data.commissionType;
      const transactionFeeType = transactionFeeTypeRaw === 'FIXED_AMOUNT' || transactionFeeTypeRaw === 'TRANSACTION_PERCENTAGE'
        ? String(transactionFeeTypeRaw)
        : 'TRANSACTION_PERCENTAGE';

      return {
        id: docSnap.id,
        name: String(data.name || docSnap.id),
        paymentFrequency: String(data.paymentFrequency || data.payment_frequency || 'BIWEEKLY'),
        cutoffDays: Number(data.cutoffDays ?? data.cutOffDays ?? data.cutoff_days ?? 0),
        isActive: data.isActive !== false && data.active !== false,
        createdAt: normalizeFirestoreDate(data.createdAt),
        updatedAt: normalizeFirestoreDate(data.updatedAt),
        wageAccessPercentageLimit: Number(data.wageAccessPercentageLimit ?? data.wage_access_percentage_limit ?? 0),
        transactionFeeType,
        transactionFeeAmount: Number(data.transactionFeeAmount ?? data.commissionAmount ?? 0),
        transactionFeePercentage: Number(data.transactionFeePercentage ?? data.commissionPercentage ?? 0),
      };
    };

    if (accessContext.isUserAdmin) {
      let totalCompanies = 0;
      if (pagination.enabled) {
        const totalSnapshot = await companiesQuery.count().get();
        metrics.incrementReads();
        totalCompanies = Number(totalSnapshot.data().count || 0);
      }

      const snapshot = await (pagination.enabled
        ? companiesQuery.offset(pagination.offset).limit(pagination.pageSize).get()
        : companiesQuery.get());
      metrics.incrementReads(snapshot.size);

      const companies = snapshot.docs.map((docSnap) => mapCompany(docSnap));
      if (!pagination.enabled) {
        totalCompanies = companies.length;
      }

      logAudit({
        functionName: 'backofficeListCompanies',
        action: AuditAction.BACKOFFICE_COMPANIES_LISTED,
        severity: 'INFO',
        userId,
        details: { total: totalCompanies, isAdmin: true },
      });
      res.status(200).json({
        success: true,
        companies,
        total: totalCompanies,
        page: pagination.enabled ? pagination.page : undefined,
        pageSize: pagination.enabled ? pagination.pageSize : undefined,
      });
      return;
    }

    const snapshot = await companiesQuery.get();
    metrics.incrementReads(snapshot.size);

    let companies = snapshot.docs
      .filter((docSnap) => {
        const data = docSnap.data() as Record<string, unknown>;
        return backofficeUserHasCompanyAccessFromData(accessContext, docSnap.id, data);
      })
      .map((docSnap) => mapCompany(docSnap));

    const totalCompanies = companies.length;
    if (pagination.enabled) {
      companies = companies.slice(pagination.offset, pagination.offset + pagination.pageSize);
    }

    logAudit({
      functionName: 'backofficeListCompanies',
      action: AuditAction.BACKOFFICE_COMPANIES_LISTED,
      severity: 'INFO',
      userId,
      details: { total: totalCompanies, isAdmin: false },
    });
    res.status(200).json({
      success: true,
      companies,
      total: totalCompanies,
      page: pagination.enabled ? pagination.page : undefined,
      pageSize: pagination.enabled ? pagination.pageSize : undefined,
    });
  } catch (error) {
    functions.logger.error('backofficeListCompanies error', { error });
    res.status(500).json({ success: false, error: 'Error al obtener compañías' });
  }
}));

export const backofficeListPeriods = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  const configuredKey = process.env.BACKOFFICE_INTERNAL_API_KEY;
  const receivedKey = req.header('x-internal-api-key');
  if (!configuredKey || !receivedKey || configuredKey !== receivedKey) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as {
    companyId?: string;
    userId?: string;
    page?: number;
    pageSize?: number;
    includePastActive?: boolean;
  };

  const companyId = body.companyId;
  const userId = body.userId;
  const includePastActive = body.includePastActive === true;
  const pagination = parsePaginationParams(body.page, body.pageSize);

  if (!companyId || !userId) {
    res.status(400).json({ success: false, error: 'companyId y userId son requeridos' });
    return;
  }

  try {
    const db = admin.firestore();
    const hasAccess = await backofficeUserHasCompanyAccess(db, userId, companyId);
    metrics.incrementReads();
    if (!hasAccess) {
      res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
      return;
    }

    let periodsQuery = db
      .collection('companies_periods')
      .where('companyId', '==', companyId)
      .where('isActive', '==', true);

    if (!includePastActive) {
      const nowReference = dayjs().tz(DEFAULT_TZ).format('YYYY-MM-DDTHH:mm:ssZ');
      periodsQuery = periodsQuery.where('endDate', '>=', nowReference);
    }

    periodsQuery = periodsQuery.orderBy('endDate', 'desc');

    let totalPeriods = 0;
    let periodDocs: admin.firestore.QueryDocumentSnapshot[] = [];

    if (pagination.enabled) {
      const totalSnapshot = await periodsQuery.count().get();
      metrics.incrementReads();
      totalPeriods = Number(totalSnapshot.data().count || 0);

      const remainingPeriods = Math.max(0, totalPeriods - pagination.offset);
      const queryLimit = Math.min(pagination.pageSize, remainingPeriods);
      const queryOffset = Math.max(0, totalPeriods - pagination.offset - queryLimit);

      if (queryLimit > 0) {
        const paginatedSnapshot = await periodsQuery.offset(queryOffset).limit(queryLimit).get();
        metrics.incrementReads(paginatedSnapshot.size);
        periodDocs = paginatedSnapshot.docs.reverse();
      }
    } else {
      const snapshot = await periodsQuery.get();
      metrics.incrementReads(snapshot.size);
      periodDocs = snapshot.docs.reverse();
      totalPeriods = periodDocs.length;
    }

    const periods: BackofficePeriod[] = periodDocs.map((docSnap) => {
      const data = docSnap.data() as Record<string, unknown>;
      return {
        id: docSnap.id,
        startDate: normalizeFirestoreDate(data.startDate),
        endDate: normalizeFirestoreDate(data.endDate),
        cutoffDate: normalizeFirestoreDate(data.cutoffDate),
        isActive: data.isActive !== false,
      };
    });

    logAudit({
      functionName: 'backofficeListPeriods',
      action: AuditAction.BACKOFFICE_PERIODS_LISTED,
      severity: 'INFO',
      userId: userId ?? undefined,
      companyId,
      details: { total: totalPeriods },
    });
    res.status(200).json({
      success: true,
      periods,
      total: totalPeriods,
      page: pagination.enabled ? pagination.page : undefined,
      pageSize: pagination.enabled ? pagination.pageSize : undefined,
    });
  } catch (error) {
    functions.logger.error('backofficeListPeriods error', { error });
    res.status(500).json({ success: false, error: 'Error al obtener periodos' });
  }
}));

export const backofficeValidateEmployeesImport = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  const configuredKey = process.env.BACKOFFICE_INTERNAL_API_KEY;
  const receivedKey = req.header('x-internal-api-key');
  if (!configuredKey || !receivedKey || configuredKey !== receivedKey) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as BackofficeValidateEmployeesImportRequest;
  const { companyId, userId, employees } = body;

  if (!companyId || !userId || !Array.isArray(employees)) {
    res.status(400).json({ success: false, error: 'companyId, userId y employees son requeridos' });
    return;
  }

  try {
    const db = admin.firestore();
    const hasAccess = await backofficeUserHasCompanyAccess(db, userId, companyId);
    metrics.incrementReads();
    if (!hasAccess) {
      res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
      return;
    }

    const normalizedEmployees = normalizeImportEmployees(employees);
    const validationResults = await evaluateEmployeeImportConflicts({
      db,
      companyId,
      employees: normalizedEmployees,
      metrics,
    });

    const blockedResults = validationResults.filter((item) => item.status === 'BLOCKED_ACTIVE_IN_OTHER_COMPANY');
    const historyResults = validationResults.filter((item) => item.status === 'HAS_HISTORY_IN_OTHER_COMPANIES');
    const blockedCount = blockedResults.length;
    const historyCount = historyResults.length;
    const okCount = validationResults.length - blockedCount - historyCount;
    const conflictResults = [...blockedResults, ...historyResults];

    logAudit({
      functionName: 'backofficeValidateEmployeesImport',
      action: AuditAction.BACKOFFICE_EMPLOYEES_IMPORT_VALIDATED,
      severity: blockedCount > 0 ? 'WARN' : 'INFO',
      userId: userId ?? undefined,
      companyId,
      details: { totalRows: validationResults.length, okCount, blockedCount, historyCount },
    });
    res.status(200).json({
      success: true,
      totalRows: validationResults.length,
      okCount,
      blockedCount,
      historyCount,
      hasBlockingConflicts: blockedCount > 0,
      validationResults: conflictResults,
    });
  } catch (error) {
    functions.logger.error('backofficeValidateEmployeesImport error', { error });
    res.status(500).json({ success: false, error: 'Error al validar empleados para importación' });
  }
}));

export const backofficeImportEmployees = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  const configuredKey = process.env.BACKOFFICE_INTERNAL_API_KEY;
  const receivedKey = req.header('x-internal-api-key');
  if (!configuredKey || !receivedKey || configuredKey !== receivedKey) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as {
    companyId?: string;
    userId?: string;
    employees?: BackofficeImportEmployee[];
  };

  const companyId = body.companyId;
  const userId = body.userId;
  const employees = body.employees;

  if (!companyId || !userId || !Array.isArray(employees)) {
    res.status(400).json({ success: false, error: 'companyId, userId y employees son requeridos' });
    return;
  }

  try {
    const db = admin.firestore();
    const hasAccess = await backofficeUserHasCompanyAccess(db, userId, companyId);
    metrics.incrementReads();
    if (!hasAccess) {
      res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
      return;
    }

    const rfcPattern = /^[A-ZÑ]{3,4}\d{6}[A-Z0-9]{3}$/;
    const nssPattern = /^\d{11}$/;
    const clabePattern = /^\d{1,18}$/;
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    const normalizedEmployees = employees.map((employee) => ({
      ...employee,
      normalizedRfc: String(employee.rfc || '').trim().toUpperCase(),
      normalizedNss: String(employee.nss || '').replace(/-/g, '').trim(),
      normalizedClabe: String(employee.clabe || '').trim(),
      normalizedEmail: String(employee.email || '').trim().toLowerCase(),
      normalizedName: String(employee.nombreCompleto || '').trim(),
      salary: Number(employee.salarioNeto),
    }));

    for (const [index, employee] of normalizedEmployees.entries()) {
      const normalizedRfc = employee.normalizedRfc;
      const normalizedNss = employee.normalizedNss;
      const normalizedClabe = employee.normalizedClabe;
      const normalizedEmail = employee.normalizedEmail;
      const normalizedName = employee.normalizedName;
      const salary = employee.salary;

      if (!rfcPattern.test(normalizedRfc)) {
        res.status(400).json({ success: false, error: `Empleado ${index + 1}: RFC inválido` });
        return;
      }

      if (!nssPattern.test(normalizedNss)) {
        res.status(400).json({ success: false, error: `Empleado ${index + 1}: NSS inválido` });
        return;
      }

      if (!clabePattern.test(normalizedClabe)) {
        res.status(400).json({ success: false, error: `Empleado ${index + 1}: CLABE inválida (solo dígitos, máximo 18)` });
        return;
      }

      if (!emailPattern.test(normalizedEmail)) {
        res.status(400).json({ success: false, error: `Empleado ${index + 1}: email inválido` });
        return;
      }

      if (normalizedName.length < 2) {
        res.status(400).json({ success: false, error: `Empleado ${index + 1}: nombreCompleto inválido` });
        return;
      }

      if (!Number.isFinite(salary) || salary <= 0 || salary > 1000000) {
        res.status(400).json({ success: false, error: `Empleado ${index + 1}: salarioNeto fuera de rango` });
        return;
      }

      if (employee.isActive === false) {
        const deactivationReason = String(employee.deactivationReason || '').trim();
        if (!deactivationReason) {
          res.status(400).json({ success: false, error: `Empleado ${index + 1}: deactivationReason es obligatorio para baja lógica` });
          return;
        }
      }

    }

    const duplicateKeys = normalizedEmployees.reduce<Record<string, number>>((acc, employee) => {
      const key = `${companyId}__${employee.normalizedRfc}`;
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});

    const duplicatedEntry = Object.entries(duplicateKeys).find(([, count]) => count > 1);
    if (duplicatedEntry) {
      const duplicatedRfc = duplicatedEntry[0].split('__')[1];
      res.status(400).json({ success: false, error: `RFC duplicado en carga para la compañía: ${duplicatedRfc}` });
      return;
    }

    const employeesToActivate = normalizedEmployees.filter((employee) => employee.isActive !== false);
    if (employeesToActivate.length > 0) {
      const validationResults = await evaluateEmployeeImportConflicts({
        db,
        companyId,
        employees: employeesToActivate,
        metrics,
      });
      const blockingConflict = validationResults.find((result) => result.status === 'BLOCKED_ACTIVE_IN_OTHER_COMPANY');
      if (blockingConflict) {
        res.status(409).json({
          success: false,
          error: `RFC ${blockingConflict.rfc} ya está activo en ${blockingConflict.activeCompanyName || blockingConflict.activeCompanyId}`,
        });
        return;
      }
    }

    const employeesCollection = db.collection('employees');
    let writes = 0;

    for (const employee of normalizedEmployees) {
      await db.runTransaction(async (transaction) => {
        const now = new Date().toISOString();
        const isActive = employee.isActive !== false;
        const deactivationReason = isActive ? null : String(employee.deactivationReason || '').trim();
        const deterministicDocId = `${companyId}__${employee.normalizedRfc}`;
        const providedEmployeeId = String(employee.id || '').trim();
        let employeeRef = employeesCollection.doc(providedEmployeeId || deterministicDocId);

        let [existingEmployeeDoc, activeWithSameRfcSnapshot] = await Promise.all([
          transaction.get(employeeRef),
          isActive
            ? transaction.get(
              employeesCollection
                .where('rfc', '==', employee.normalizedRfc)
                .where('isActive', '==', true)
                .limit(10)
            )
            : Promise.resolve(null),
        ]);

        metrics.incrementReads();
        if (activeWithSameRfcSnapshot) {
          metrics.incrementReads(activeWithSameRfcSnapshot.size);
        }

        if (providedEmployeeId && !existingEmployeeDoc.exists && providedEmployeeId !== deterministicDocId) {
          employeeRef = employeesCollection.doc(deterministicDocId);
          existingEmployeeDoc = await transaction.get(employeeRef);
          metrics.incrementReads();
        }

        if (existingEmployeeDoc.exists) {
          const existingData = existingEmployeeDoc.data() as Record<string, unknown>;
          const existingCompanyId = String(existingData.companyId || '');
          const existingRfc = String(existingData.rfc || '').trim().toUpperCase();

          if (existingCompanyId && existingCompanyId !== companyId) {
            throw new Error(`EMPLOYEE_COMPANY_MISMATCH:${employee.normalizedRfc}:${existingCompanyId}`);
          }

          if (existingRfc && existingRfc !== employee.normalizedRfc) {
            throw new Error(`EMPLOYEE_RFC_MISMATCH:${employee.normalizedRfc}:${existingRfc}`);
          }
        }

        if (activeWithSameRfcSnapshot) {
          const activeInOtherCompany = activeWithSameRfcSnapshot.docs.find((docSnap) => {
            const docCompanyId = String((docSnap.data() as Record<string, unknown>).companyId || '');
            return docCompanyId !== companyId;
          });

          if (activeInOtherCompany) {
            const activeCompanyId = String((activeInOtherCompany.data() as Record<string, unknown>).companyId || '');
            throw new Error(`ACTIVE_IN_OTHER_COMPANY:${employee.normalizedRfc}:${activeCompanyId}`);
          }
        }

        const basePayload = {
          rfc: employee.normalizedRfc,
          email: employee.normalizedEmail,
          nombreCompleto: employee.normalizedName,
          salarioNeto: employee.salary,
          nss: employee.normalizedNss,
          clabe: employee.normalizedClabe,
          companyId,
          isActive,
          deactivation_reason: deactivationReason,
          updatedAt: now,
          updatedBy: userId,
        };

        if (existingEmployeeDoc.exists) {
          transaction.set(employeeRef, basePayload, { merge: true });
        } else {
          transaction.set(employeeRef, {
            ...basePayload,
            createdAt: now,
            createdBy: userId,
          }, { merge: true });
        }
      });

      writes += 1;
    }

    metrics.incrementWrites(writes);

    await Promise.all(
      employees.map(async (employee) => {
        try {
          await provisionOrDisableEmployeeUser({
            email: employee.email,
            fullName: employee.nombreCompleto,
            companyId,
            isActive: employee.isActive !== false,
            metrics,
          });
        } catch (error) {
          functions.logger.error('Error provisioning/disabling employee user', {
            email: employee.email,
            companyId,
            error,
          });
        }
      })
    );

    logAudit({
      functionName: 'backofficeImportEmployees',
      action: AuditAction.BACKOFFICE_EMPLOYEES_IMPORTED,
      severity: 'INFO',
      userId: userId ?? undefined,
      companyId,
      details: { importedCount: employees.length },
    });
    res.status(200).json({ success: true, importedCount: employees.length });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('EMPLOYEE_COMPANY_MISMATCH:')) {
      const [, blockedRfc] = error.message.split(':');
      res.status(403).json({
        success: false,
        error: `No se permite actualizar RFC ${blockedRfc} con un registro de otra compañía`,
      });
      return;
    }

    if (error instanceof Error && error.message.startsWith('EMPLOYEE_RFC_MISMATCH:')) {
      const [, requestedRfc, existingRfc] = error.message.split(':');
      res.status(409).json({
        success: false,
        error: `Conflicto de RFC: solicitado ${requestedRfc}, existente ${existingRfc}`,
      });
      return;
    }

    if (error instanceof Error && error.message.startsWith('ACTIVE_IN_OTHER_COMPANY:')) {
      const [, blockedRfc, blockedCompanyId] = error.message.split(':');
      res.status(409).json({
        success: false,
        error: `RFC ${blockedRfc} ya está activo en otra compañía (${blockedCompanyId})`,
      });
      return;
    }

    functions.logger.error('backofficeImportEmployees error', { error });
    res.status(500).json({ success: false, error: 'Error al importar empleados' });
  }
}));

export const backofficeUpdateTransactionStatus = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  const configuredKey = process.env.BACKOFFICE_INTERNAL_API_KEY;
  const receivedKey = req.header('x-internal-api-key');
  if (!configuredKey || !receivedKey || configuredKey !== receivedKey) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as BackofficeUpdateTransactionStatusRequest;
  const { transactionId, userId, status, cancelationReason } = body;

  if (!transactionId || !userId || !status) {
    res.status(400).json({ success: false, error: 'transactionId, userId y status son requeridos' });
    return;
  }

  if (status === 'REJECTED_BY_ADMIN' && !cancelationReason?.trim()) {
    res.status(400).json({ success: false, error: 'cancelationReason es obligatorio cuando el status es REJECTED_BY_ADMIN' });
    return;
  }

  const allowedStatuses = new Set(['DISBURSED', 'REJECTED_BY_ADMIN']);
  if (!allowedStatuses.has(status)) {
    res.status(400).json({ success: false, error: 'status inválido para operación de backoffice' });
    return;
  }

  try {
    const db = admin.firestore();
    const txRef = db.collection('transactions').doc(transactionId);
    const txDoc = await txRef.get();
    metrics.incrementReads();

    if (!txDoc.exists) {
      res.status(404).json({ success: false, error: 'Transacción no encontrada' });
      return;
    }

    const txData = txDoc.data() as Record<string, unknown>;
    const companyId = String(txData.companyId || '');
    const transactionAmount = Number(txData.amount || 0);
    if (!companyId) {
      res.status(400).json({ success: false, error: 'La transacción no tiene companyId válido' });
      return;
    }

    if (!Number.isFinite(transactionAmount) || transactionAmount <= 0) {
      res.status(422).json({ success: false, error: 'La transacción tiene un monto inválido para cambiar de estatus' });
      return;
    }

    const hasAccess = await backofficeUserHasCompanyAccess(db, userId, companyId);
    metrics.incrementReads();
    if (!hasAccess) {
      res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
      return;
    }

    if (status === 'DISBURSED') {
      const createdAtMs = getCreatedAtMs(txData.createdAt);
      if (createdAtMs === null) {
        res.status(422).json({ success: false, error: 'La transacción no tiene fecha de creación válida' });
        return;
      }

      const cancelWindowMinutes = await getCancelWindowMinutes();
      const requiredElapsedMs = cancelWindowMinutes * 60 * 1000;
      const elapsedMs = Date.now() - createdAtMs;

      if (elapsedMs < requiredElapsedMs) {
        res.status(400).json({
          success: false,
          error: `No se puede disbursear antes de ${cancelWindowMinutes} minuto(s) desde la creación de la solicitud`,
        });
        return;
      }
    }

    await db.runTransaction(async (transaction) => {
      const freshTx = await transaction.get(txRef);
      metrics.incrementReads();
      if (!freshTx.exists) {
        throw new Error('TRANSACTION_NOT_FOUND');
      }

      const currentStatus = String(freshTx.get('status') || '');
      if (currentStatus !== 'REQUEST') {
        throw new Error('INVALID_STATUS_TRANSITION');
      }

      const updates: Record<string, unknown> = {
        status,
        updatedAt: new Date().toISOString(),
        updatedBy: userId,
        cancelation_reason: status === 'REJECTED_BY_ADMIN' ? cancelationReason?.trim() || '' : null,
      };

      transaction.update(txRef, updates);
      metrics.incrementWrites();
    });

    logAudit({
      functionName: 'backofficeUpdateTransactionStatus',
      action: AuditAction.BACKOFFICE_TRANSACTION_STATUS_UPDATED,
      severity: 'INFO',
      userId: userId ?? undefined,
      companyId,
      resourceId: transactionId,
      details: { status, amount: transactionAmount },
    });
    res.status(200).json({ success: true, transactionId });
  } catch (error) {
    if (error instanceof Error && error.message === 'TRANSACTION_NOT_FOUND') {
      res.status(404).json({ success: false, error: 'Transacción no encontrada' });
      return;
    }

    if (error instanceof Error && error.message === 'INVALID_STATUS_TRANSITION') {
      res.status(409).json({ success: false, error: 'La transacción ya no está en estatus REQUEST' });
      return;
    }

    functions.logger.error('backofficeUpdateTransactionStatus error', { error });
    res.status(500).json({ success: false, error: 'Error al actualizar estatus de transacción' });
  }
}));

export const backofficeGenerateCollectionReport = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  const configuredKey = process.env.BACKOFFICE_INTERNAL_API_KEY;
  const receivedKey = req.header('x-internal-api-key');
  if (!configuredKey || !receivedKey || configuredKey !== receivedKey) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as {
    companyId?: string;
    periodId?: string;
    userId?: string;
  };

  const { companyId, periodId, userId } = body;

  if (!companyId || !periodId || !userId) {
    res.status(400).json({ success: false, error: 'companyId, periodId y userId son requeridos' });
    return;
  }

  try {
    const db = admin.firestore();

    const hasAccess = await backofficeUserHasCompanyAccess(db, userId, companyId);
    metrics.incrementReads();
    if (!hasAccess) {
      res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
      return;
    }

    const reportData = await getCollectionReportData(periodId, companyId);
    const pdfBuffer = await generateCollectionReportPDF(reportData);
    const pdfBase64 = `data:application/pdf;base64,${pdfBuffer.toString('base64')}`;

    logAudit({
      functionName: 'backofficeGenerateCollectionReport',
      action: AuditAction.BACKOFFICE_COLLECTION_REPORT_GENERATED,
      severity: 'INFO',
      userId: userId ?? undefined,
      companyId,
      resourceId: periodId,
    });
    res.status(200).json({
      success: true,
      pdfBase64,
      report: {
        companyName: reportData.company.name,
        periodStart: reportData.period.startDate,
        periodEnd: reportData.period.endDate,
        cutoffDate: reportData.period.cutoffDate,
        generatedAt: reportData.generatedAt,
        summary: reportData.summary,
      },
    });
  } catch (error) {
    functions.logger.error('backofficeGenerateCollectionReport error', { error });
    res.status(500).json({ success: false, error: 'Error al generar reporte de cobranza' });
  }
}));

export const backofficeSaveCompany = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  if (!hasValidInternalApiKey(req)) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as BackofficeSaveCompanyRequest;
  const {
    id,
    userId,
    name,
    paymentFrequency,
    cutoffDays,
    isActive,
    wageAccessPercentageLimit,
    transactionFeeType,
    transactionFeeAmount,
    transactionFeePercentage,
    contactName,
    contactEmail,
    contactPhone,
  } = body;

  if (!userId || !name || !paymentFrequency || transactionFeeType == null) {
    res.status(400).json({ success: false, error: 'userId, name, paymentFrequency y transactionFeeType son requeridos' });
    return;
  }

  try {
    const db = admin.firestore();
    const savedId = id || db.collection('companies').doc().id;

    if (id) {
      const hasAccess = await backofficeUserHasCompanyAccess(db, userId, id);
      metrics.incrementReads();
      if (!hasAccess) {
        res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
        return;
      }
    }

    const now = new Date().toISOString();
    const companyPayload: Record<string, unknown> = {
      name: name.trim(),
      paymentFrequency,
      cutoffDays: Number(cutoffDays ?? 0),
      isActive: isActive !== false,
      wageAccessPercentageLimit: Number(wageAccessPercentageLimit ?? 0),
      transactionFeeType,
      transactionFeeAmount: transactionFeeType === 'FIXED_AMOUNT' ? Number(transactionFeeAmount ?? 0) : null,
      transactionFeePercentage: transactionFeeType === 'TRANSACTION_PERCENTAGE' ? Number(transactionFeePercentage ?? 0) : null,
      nameSubstrings: generateSubstrings(name),
      updatedAt: now,
      updatedBy: userId,
    };

    if (id) {
      await db.collection('companies').doc(savedId).set(companyPayload, { merge: true });
      metrics.incrementWrites();
    } else {
      await db.collection('companies').doc(savedId).set({
        ...companyPayload,
        createdAt: now,
        createdBy: userId,
      }, { merge: true });
      metrics.incrementWrites();
    }

    const normalizedContactInfo = normalizeCompanyContactInfo({
      contactName,
      contactEmail,
      contactPhone,
    });
    const hasContactInfo = Boolean(
      normalizedContactInfo.contactName
      || normalizedContactInfo.contactEmail
      || normalizedContactInfo.contactPhone
    );

    if (hasContactInfo) {
      await upsertCompanyContactInfo({
        db,
        companyId: savedId,
        userId,
        contactInfo: normalizedContactInfo,
        metrics,
      });
    }

    logAudit({
      functionName: 'backofficeSaveCompany',
      action: AuditAction.BACKOFFICE_COMPANY_SAVED,
      severity: 'INFO',
      userId: userId ?? undefined,
      companyId: savedId,
      details: { isCreate: !id, name: name.trim() },
    });
    res.status(200).json({ success: true, companyId: savedId });
  } catch (error) {
    functions.logger.error('backofficeSaveCompany error', { error });
    res.status(500).json({ success: false, error: 'Error al guardar compañía' });
  }
}));

export const backofficeCompanyContactInfo = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  if (!hasValidInternalApiKey(req)) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const companyId = req.method === 'GET'
    ? String(req.query.companyId || '')
    : String(((req.body || {}) as BackofficeCompanyContactInfo).companyId || '');
  const userId = req.method === 'GET'
    ? String(req.query.userId || '')
    : String(((req.body || {}) as BackofficeCompanyContactInfo).userId || '');

  if (!companyId || !userId) {
    res.status(400).json({ success: false, error: 'companyId y userId son requeridos' });
    return;
  }

  try {
    const db = admin.firestore();
    const hasAccess = await backofficeUserHasCompanyAccess(db, userId, companyId);
    metrics.incrementReads();
    if (!hasAccess) {
      res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
      return;
    }

    if (req.method === 'POST') {
      const body = (req.body || {}) as BackofficeCompanyContactInfo;

      await upsertCompanyContactInfo({
        db,
        companyId,
        userId,
        contactInfo: {
          contactName: body.contactName,
          contactEmail: body.contactEmail,
          contactPhone: body.contactPhone,
        },
        metrics,
      });

      logAudit({
        functionName: 'backofficeCompanyContactInfo',
        action: AuditAction.BACKOFFICE_COMPANY_CONTACT_INFO_UPDATED,
        severity: 'INFO',
        userId: userId ?? undefined,
        companyId,
      });
      res.status(200).json({ success: true });
      return;
    }

    const contactDoc = await db.collection('companies_contact_info').doc(companyId).get();
    metrics.incrementReads();
    if (contactDoc.exists) {
      const data = contactDoc.data() as Record<string, unknown>;
      logAudit({
        functionName: 'backofficeCompanyContactInfo',
        action: AuditAction.BACKOFFICE_COMPANY_CONTACT_INFO_ACCESSED,
        severity: 'INFO',
        userId: userId ?? undefined,
        companyId,
      });
      res.status(200).json({
        success: true,
        contactInfo: {
          contactName: String(data.contactName || ''),
          contactEmail: String(data.contactEmail || ''),
          contactPhone: String(data.contactPhone || ''),
        },
      });
      return;
    }

    const fallback = await db
      .collection('companies_contact_info')
      .where('companyId', '==', companyId)
      .get();
    metrics.incrementReads(fallback.size);

    if (fallback.empty) {
      logAudit({
        functionName: 'backofficeCompanyContactInfo',
        action: AuditAction.BACKOFFICE_COMPANY_CONTACT_INFO_ACCESSED,
        severity: 'INFO',
        userId: userId ?? undefined,
        companyId,
      });
      res.status(200).json({ success: true, contactInfo: null });
      return;
    }

    const fallbackContactInfo = selectLatestCompanyContactInfo(fallback.docs);

    await upsertCompanyContactInfo({
      db,
      companyId,
      userId,
      contactInfo: fallbackContactInfo,
      metrics,
    });

    const legacyDocs = fallback.docs.filter((docSnap) => docSnap.id !== companyId);
    for (const docsChunk of chunkArray(legacyDocs, 400)) {
      const batch = db.batch();
      for (const docSnap of docsChunk) {
        batch.delete(docSnap.ref);
      }
      if (docsChunk.length > 0) {
        await batch.commit();
        metrics.incrementWrites(docsChunk.length);
      }
    }

    logAudit({
      functionName: 'backofficeCompanyContactInfo',
      action: AuditAction.BACKOFFICE_COMPANY_CONTACT_INFO_ACCESSED,
      severity: 'INFO',
      userId: userId ?? undefined,
      companyId,
    });
    res.status(200).json({
      success: true,
      contactInfo: {
        contactName: fallbackContactInfo.contactName,
        contactEmail: fallbackContactInfo.contactEmail,
        contactPhone: fallbackContactInfo.contactPhone,
      },
    });
  } catch (error) {
    functions.logger.error('backofficeCompanyContactInfo error', { error });
    res.status(500).json({ success: false, error: 'Error al obtener información de contacto' });
  }
}));

export const backofficeSavePeriods = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  const configuredKey = process.env.BACKOFFICE_INTERNAL_API_KEY;
  const receivedKey = req.header('x-internal-api-key');
  if (!configuredKey || !receivedKey || configuredKey !== receivedKey) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as BackofficeSavePeriodsRequest;
  const { companyId, userId, periods } = body;
  if (!companyId || !userId || !Array.isArray(periods) || periods.length === 0) {
    res.status(400).json({ success: false, error: 'companyId, userId y periods son requeridos' });
    return;
  }

  try {
    const db = admin.firestore();
    const hasAccess = await backofficeUserHasCompanyAccess(db, userId, companyId);
    metrics.incrementReads();
    if (!hasAccess) {
      res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
      return;
    }

    const now = new Date().toISOString();
    const batch = db.batch();

    for (const period of periods) {
      if (!period.startDate || !period.endDate || !period.cutoffDate) {
        res.status(400).json({ success: false, error: 'Cada periodo requiere startDate, endDate y cutoffDate' });
        return;
      }

      if (period.id) {
        const periodRef = db.collection('companies_periods').doc(period.id);
        batch.set(periodRef, {
          companyId,
          startDate: period.startDate,
          endDate: period.endDate,
          cutoffDate: period.cutoffDate,
          isActive: period.isActive !== false,
          updatedAt: now,
          updatedBy: userId,
        }, { merge: true });
      } else {
        const periodRef = db.collection('companies_periods').doc();
        batch.set(periodRef, {
          companyId,
          startDate: period.startDate,
          endDate: period.endDate,
          cutoffDate: period.cutoffDate,
          isActive: true,
          createdAt: now,
          createdBy: userId,
          updatedAt: now,
          updatedBy: userId,
        });
      }
    }

    await batch.commit();
    metrics.incrementWrites(periods.length);
    logAudit({
      functionName: 'backofficeSavePeriods',
      action: AuditAction.BACKOFFICE_PERIODS_SAVED,
      severity: 'INFO',
      userId: userId ?? undefined,
      companyId,
      details: { savedCount: periods.length },
    });
    res.status(200).json({ success: true, savedCount: periods.length });
  } catch (error) {
    functions.logger.error('backofficeSavePeriods error', { error });
    res.status(500).json({ success: false, error: 'Error al guardar periodos' });
  }
}));

export const backofficeDeactivatePeriod = functions.https.onRequest(async (req, res) => withRequestMetrics(req, res, async (metrics) => {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método no permitido' });
    return;
  }

  const configuredKey = process.env.BACKOFFICE_INTERNAL_API_KEY;
  const receivedKey = req.header('x-internal-api-key');
  if (!configuredKey || !receivedKey || configuredKey !== receivedKey) {
    res.status(401).json({ success: false, error: 'No autorizado' });
    return;
  }

  const body = req.body as { periodId?: string; userId?: string };
  const periodId = body.periodId;
  const userId = body.userId;
  if (!periodId || !userId) {
    res.status(400).json({ success: false, error: 'periodId y userId son requeridos' });
    return;
  }

  try {
    const db = admin.firestore();
    const periodDoc = await db.collection('companies_periods').doc(periodId).get();
    metrics.incrementReads();
    if (!periodDoc.exists) {
      res.status(404).json({ success: false, error: 'Periodo no encontrado' });
      return;
    }

    const companyId = String((periodDoc.data() as Record<string, unknown>).companyId || '');
    if (!companyId) {
      res.status(400).json({ success: false, error: 'Periodo sin companyId válido' });
      return;
    }

    const hasAccess = await backofficeUserHasCompanyAccess(db, userId, companyId);
    metrics.incrementReads();
    if (!hasAccess) {
      res.status(403).json({ success: false, error: 'No tienes acceso a esta compañía' });
      return;
    }

    await db.collection('companies_periods').doc(periodId).set({
      isActive: false,
      updatedAt: new Date().toISOString(),
      updatedBy: userId,
    }, { merge: true });
    metrics.incrementWrites();

    logAudit({
      functionName: 'backofficeDeactivatePeriod',
      action: AuditAction.BACKOFFICE_PERIOD_DEACTIVATED,
      severity: 'INFO',
      userId: userId ?? undefined,
      companyId,
      resourceId: periodId,
    });
    res.status(200).json({ success: true });
  } catch (error) {
    functions.logger.error('backofficeDeactivatePeriod error', { error });
    res.status(500).json({ success: false, error: 'Error al dar de baja periodo' });
  }
}));
