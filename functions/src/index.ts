export { onTransactionDisbursed } from './triggers/onDisbursedTriggers';
import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';
import { findEarlyWageSummary } from './services/earlyWageSummaryService';
import { EarlyWageSummary } from './models/EarlyWageSummary';
import { findActiveEmployeeByEmail, calculateMaxAllowedToRequest } from './services/employeeService';
import { Employee } from './models/Employee';
import { findActiveCompanyById } from './services/companyService';
import { Company } from './models/Company';
import { findActivePeriodByCompanyId } from './services/periodService';
import { CompanyPeriod } from './models/CompanyPeriod';
import { calculateWorkedDays } from './services/periodService';
import { calculateTotalPeriodDays } from './services/periodService';
import { findPendingRequest } from './services/transactionService';
import { Transaction } from './models/Transaction';
import { getCollectionReportData } from './services/reportService';
import { generateCollectionReportPDF } from './services/pdfGeneratorService';
import { calculateTransactionFee } from './services/feeService';
import { getCancelWindowMinutes } from './services/cancelWindowService';
import { CallableRequestMetrics, withCallableRequestMetrics } from './observability/callableRequestMetrics';
import { logAudit, logAnomaly, AuditAction } from './observability/auditLogger';
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
export {
  backofficeCompanyContactInfo,
  backofficeDeactivatePeriod,
  backofficeGenerateCollectionReport,
  backofficeGetPendingTransactions,
  backofficeImportEmployees,
  backofficeValidateEmployeesImport,
  backofficeListCompanies,
  backofficeListEmployees,
  backofficeListPeriods,
  backofficeSaveCompany,
  backofficeSavePeriods,
  backofficeUpdateTransactionStatus,
} from './handlers/backofficeHandlers';


dayjs.extend(utc);
dayjs.extend(timezone);

// Inicializa la app de admin (usa las credenciales del entorno / emulador si están disponibles)
admin.initializeApp();
const DEFAULT_TZ = process.env.DEFAULT_TZ || 'America/Mazatlan';

async function fetchCurrentPeriodMovements(params: {
  employeeId: string;
  companyId: string;
  periodId: string;
  metrics: CallableRequestMetrics;
}): Promise<any[]> {
  const { employeeId, companyId, periodId, metrics } = params;
  const db = admin.firestore();
  const movements: any[] = [];

  const transSnap = await db.collection('transactions')
    .where('employeeId', '==', employeeId)
    .where('companyId', '==', companyId)
    .where('periodId', '==', periodId)
    .orderBy('createdAt', 'desc')
    .get();
  metrics.incrementReads(transSnap.size);

  for (const transDoc of transSnap.docs) {
    const transData = transDoc.data();
    const feeSnap = await db.collection('transactions_fees')
      .where('transactionId', '==', transDoc.id)
      .where('employeeId', '==', employeeId)
      .where('companyId', '==', companyId)
      .where('periodId', '==', periodId)
      .limit(1)
      .get();
    metrics.incrementReads(feeSnap.size);

    let feeAmount = null;
    if (!feeSnap.empty) {
      const feeDoc = feeSnap.docs[0];
      const feeData = feeDoc.data();
      feeAmount = parseFloat(feeData.amount);
    }

    movements.push({
      date: transData.createdAt,
      amount: parseFloat(transData.amount),
      status: transData.status,
      fee: feeAmount,
    });
  }

  return movements;
}

// Handlers puros (fáciles de testear)
export const v1WageRequestHandler = async (data: any, context: functions.https.CallableContext) => {
  return withCallableRequestMetrics('onCall:v1WageRequest', async (metrics) => {
    // Obtener el correo del usuario autenticado
    const email = context.auth?.token?.email;
    if (!email) {
      throw new functions.https.HttpsError('unauthenticated', 'No se encontró email de usuario autenticado');
    }
    const userId = context.auth?.uid;

  // Obtener amount del parámetro
    const requestedAmount = typeof data?.amount === 'string' ? parseFloat(data.amount) : data.amount;
    const requestFcmToken = typeof data?.fcmToken === 'string' ? data.fcmToken.trim() : '';
      if (
        typeof requestedAmount !== 'number' ||
        !Number.isFinite(requestedAmount) ||
        Math.round(requestedAmount * 100) / 100 !== requestedAmount ||
        requestedAmount < 1
      ) {
      throw new functions.https.HttpsError('invalid-argument', 'El monto solicitado no es válido');
    }

  // Buscar empleado por email usando employeeService
    return findActiveEmployeeByEmail(email)
      .then(async (employee) => {
      metrics.incrementReads();
      const employeeId = employee.id;
      const companyId = employee.companyId;
      if (!companyId) {
        throw new functions.https.HttpsError('not-found', 'Empleado sin empresa');
      }

      // Obtener periodo actual usando periodService
      const tz = DEFAULT_TZ;
      const now = dayjs().tz(tz);
      const activePeriod = await findActivePeriodByCompanyId(companyId, tz);
      metrics.incrementReads();
      if (!activePeriod) {
        // Lanzar error claro si no hay periodo activo
        throw new functions.https.HttpsError('failed-precondition', 'No se encontró periodo activo para la empresa');
      }

      // Obtener datos de la empresa para las fees usando companyService
      const company = await findActiveCompanyById(companyId);
      metrics.incrementReads();
      if (!company) {
        throw new functions.https.HttpsError('not-found', 'Empresa no encontrada o inactiva');
      }

      // Validar que el monto solicitado no excede el máximo permitido server-side
      const summary = await findEarlyWageSummary(employeeId, activePeriod.id);
      metrics.incrementReads();
      const periodTotalRequests = summary?.periodTotalRequests ?? 0;
      const totalPeriodDays = calculateTotalPeriodDays(activePeriod.startDate, activePeriod.endDate);
      const workedDays = calculateWorkedDays(now.toISOString(), activePeriod.startDate, tz);
      const maxAllowedToRequest = calculateMaxAllowedToRequest(
        company.wageAccessPercentageLimit ?? 0,
        employee.salarioNeto ?? 0,
        totalPeriodDays,
        workedDays,
        periodTotalRequests
      );
      if (requestedAmount > maxAllowedToRequest) {
        logAnomaly('v1WageRequest', AuditAction.WAGE_REQUEST_REJECTED_AMOUNT_EXCEEDED, {
          userId: userId ?? undefined,
          employeeId,
          companyId,
          resourceId: activePeriod.id,
          requestedAmount,
          maxAllowedToRequest,
        });
        throw new functions.https.HttpsError('invalid-argument', 'El monto solicitado supera el límite permitido');
      }

      const timestamp = now.toISOString();
      const transactionData = {
        createdAt: timestamp,
        updatedAt: timestamp,
        createdBy: userId,
        updatedBy: userId,
        requestFcmToken: requestFcmToken || null,
        periodId: activePeriod.id,
        employeeId,
        companyId,
        amount: requestedAmount,
        status: "REQUEST"
      };

      // Usar una transacción de Firestore para guardar ambos registros
      const db = admin.firestore();
      await db.runTransaction(async (t) => {
        // Verificar solicitud pendiente DENTRO de la transacción para evitar race condition
        const existingRequest = await findPendingRequest(companyId, employeeId, activePeriod.id, t);
        metrics.incrementReads();
        if (existingRequest !== null) {
          logAnomaly('v1WageRequest', AuditAction.CONCURRENT_REQUEST_BLOCKED, {
            userId: userId ?? undefined,
            employeeId,
            companyId,
            resourceId: activePeriod.id,
          });
          throw new functions.https.HttpsError('failed-precondition', 'Ya existe una solicitud pendiente');
        }

        // Crear registro en transactions y obtener el ID
        const transactionRef = db.collection('transactions').doc();
        t.set(transactionRef, transactionData);
        metrics.incrementWrites();

        // Calcular el amount del transaction fee
        const transactionFeeType = company?.transactionFeeType ?? null;
        const transactionFeeAmount = company?.transactionFeeAmount ?? null;
        const transactionFeePercentage = company?.transactionFeePercentage ?? null;
        const feeAmount = calculateTransactionFee({
          amount: requestedAmount,
          feeType: transactionFeeType,
          fixedAmount: transactionFeeAmount,
          percentage: transactionFeePercentage,
        });

        const feeData = {
          transactionId: transactionRef.id,
          employeeId,
          companyId,
          periodId: activePeriod.id,
          transactionFeeType,
          transactionFeeAmount: transactionFeeAmount,
          transactionFeePercentage: transactionFeePercentage,
          amount: feeAmount,
          status: "PENDING",
          createdAt: timestamp,
          createdBy: userId,
          updatedAt: timestamp,
          updatedBy: userId,
        };
        const feeRef = db.collection('transactions_fees').doc();
        t.set(feeRef, feeData);
        metrics.incrementWrites();
      });

      logAudit({
        functionName: 'v1WageRequest',
        action: AuditAction.WAGE_REQUEST_CREATED,
        severity: 'INFO',
        userId: userId ?? undefined,
        employeeId,
        companyId,
        resourceId: activePeriod.id,
        details: { amount: requestedAmount },
      });

      return {
        status: 'success'
      };
    })
    .catch((err) => {
      throw err;
    });
  });
};

export const v1WageRequestCancelHandler = async (data: any, context: functions.https.CallableContext) => {
  void data;
  return withCallableRequestMetrics('onCall:v1WageRequestCancel', async (metrics) => {
  // Obtener el correo del usuario autenticado
    const email = context.auth?.token?.email;
    if (!email) {
      throw new functions.https.HttpsError('unauthenticated', 'No se encontró email de usuario autenticado');
    }

    const userId = context.auth?.uid;

  // Buscar empleado por email usando employeeService
    return findActiveEmployeeByEmail(email)
      .then(async (employee) => {
      metrics.incrementReads();
      const employeeId = employee.id;
      const companyId = employee.companyId;
      if (!companyId) {
        throw new functions.https.HttpsError('not-found', 'Empleado sin empresa');
      }

       // Obtener datos de la empresa para las fees usando companyService

      const company = await findActiveCompanyById(companyId);
      metrics.incrementReads();
      if (!company) {
        throw new functions.https.HttpsError('not-found', 'Empresa no encontrada o inactiva');
      }

      // Obtener periodo actual usando periodService
      const tz = DEFAULT_TZ;
      const now = dayjs().tz(tz);
      const activePeriod = await findActivePeriodByCompanyId(companyId, tz);
      metrics.incrementReads();
      if (!activePeriod) {
        throw new functions.https.HttpsError('failed-precondition', 'No hay periodo activo');
      }
      const finalPeriodId = activePeriod.id;

      // Cancelar transacciones pendientes para este empleado, empresa y periodo
      const db = admin.firestore();
      let canceledTransactionId: string | null = null;
      await db.runTransaction(async (t) => {
        // Buscar transacción pendiente usando findPendingRequest
        const pendingTransaction = await findPendingRequest(companyId, employeeId, finalPeriodId);
        metrics.incrementReads();
        if (pendingTransaction) {
          // Validar que la cancelación está dentro de la ventana de tiempo permitida
          const cancelWindowMinutes = await getCancelWindowMinutes();
          const createdAt = dayjs(pendingTransaction.createdAt);
          const minutesSinceCreated = now.diff(createdAt, 'minute');
          if (minutesSinceCreated > cancelWindowMinutes) {
            logAnomaly('v1WageRequestCancel', AuditAction.CANCEL_OUTSIDE_WINDOW, {
              userId: userId ?? undefined,
              employeeId,
              companyId,
              resourceId: finalPeriodId,
              minutesSinceCreated,
              cancelWindowMinutes,
            });
            throw new functions.https.HttpsError('deadline-exceeded', 'El tiempo para cancelar ha expirado');
          }

          const transRef = db.collection('transactions').doc(pendingTransaction.id);
          t.update(transRef, {
            status: 'CANCELED',
            updatedAt: now.toISOString(),
            updatedBy: userId
          });
          canceledTransactionId = pendingTransaction.id;
          metrics.incrementWrites();
        }
      });

      logAudit({
        functionName: 'v1WageRequestCancel',
        action: AuditAction.WAGE_REQUEST_CANCELED,
        severity: 'INFO',
        userId: userId ?? undefined,
        employeeId,
        companyId,
        resourceId: finalPeriodId,
      });

      return {
        status: 'success'
      };
    })
    .catch((err) => {
      throw err;
    });
  });
}

export const v1HomeSummaryHandler = async (data: any, context: functions.https.CallableContext) => {
  void data;
  return withCallableRequestMetrics('onCall:v1HomeSummary', async (metrics) => {
    const email = context.auth?.token?.email;
    if (!email) {
      throw new functions.https.HttpsError('unauthenticated', 'No se encontró email de usuario autenticado');
    }

    return findActiveEmployeeByEmail(email)
      .then(async (employee: Employee) => {
        metrics.incrementReads();
        const employeeId = employee.id;

        const nombreCompleto = employee.nombreCompleto || '';
        const primerNombre = nombreCompleto.split(' ')[0] || '';

        const companyId = employee.companyId;
        if (!companyId) {
          throw new functions.https.HttpsError('not-found', 'Empleado sin empresa');
        }

        const company: Company = await findActiveCompanyById(companyId);
        metrics.incrementReads();
        if (!company) {
          throw new functions.https.HttpsError('not-found', 'Empresa no encontrada o inactiva');
        }

        const tz = DEFAULT_TZ;
        const now = dayjs().tz(tz);
        const activePeriod: CompanyPeriod | null = await findActivePeriodByCompanyId(companyId, tz);
        metrics.incrementReads();

        const serviceAvailable = !!activePeriod && !activePeriod.isCutoff;

        let workedDays = 0;
        if (!!activePeriod) {
          workedDays = calculateWorkedDays(now.format(), activePeriod.startDate, tz);
        }

        let pendingRequest: Transaction | null = null;
        if (activePeriod) {
          pendingRequest = await findPendingRequest(companyId, employeeId, activePeriod.id);
          metrics.incrementReads();
        }

        let totalPeriodDays = 0;
        if (activePeriod?.startDate && activePeriod?.endDate) {
          totalPeriodDays = calculateTotalPeriodDays(activePeriod.startDate, activePeriod.endDate);
        }

        let maxAllowedToRequest = null;
        let periodTotalRequests = 0;
        if (company?.wageAccessPercentageLimit && employee?.salarioNeto) {
          if (activePeriod) {
            const summary: EarlyWageSummary | null = await findEarlyWageSummary(employeeId, activePeriod.id);
            metrics.incrementReads();
            if (summary) {
              periodTotalRequests = summary.periodTotalRequests;
            }
          }

          const pendingAmount = pendingRequest !== null && pendingRequest !== undefined
            ? Number(pendingRequest.amount)
            : 0;
          const pendingFeeAmount = !isNaN(pendingAmount) && pendingAmount > 0
            ? calculateTransactionFee({
                amount: pendingAmount,
                feeType: company?.transactionFeeType ?? null,
                fixedAmount: company?.transactionFeeAmount ?? null,
                percentage: company?.transactionFeePercentage ?? null,
              })
            : 0;

          maxAllowedToRequest = calculateMaxAllowedToRequest(
            company.wageAccessPercentageLimit,
            employee.salarioNeto,
            totalPeriodDays,
            workedDays,
            periodTotalRequests,
            pendingAmount,
            pendingFeeAmount
          );
        }

        const response: any = {
          firstName: primerNombre,
          companyId,
          transactionFeeType: company?.transactionFeeType ?? null,
          transactionFeeAmount: company?.transactionFeeAmount ?? null,
          transactionFeePercentage: company?.transactionFeePercentage ?? null,
          paymentFrequency: company?.paymentFrequency ?? null,
          serviceAvailable: serviceAvailable,
          workedDays: workedDays,
        };

        if (pendingRequest !== null && pendingRequest !== undefined) {
          response.pendingRequest = pendingRequest.amount;
          response.pendingRequestCreatedAt = pendingRequest.createdAt;
        }

        if (maxAllowedToRequest !== null) {
          response.maxAllowedToRequest = maxAllowedToRequest;
        }

        let movements: any[] | null = null;
        try {
          if (!activePeriod) {
            throw new functions.https.HttpsError('failed-precondition', 'No hay periodo activo');
          }

          movements = await fetchCurrentPeriodMovements({
            employeeId,
            companyId,
            periodId: activePeriod.id,
            metrics,
          });
        } catch (movementError) {
          functions.logger.error('v1HomeSummary movements error', { error: movementError });
          movements = null;
        }

        response.movements = movements;
        logAudit({
          functionName: 'v1HomeSummary',
          action: AuditAction.HOME_SUMMARY_ACCESSED,
          severity: 'INFO',
          userId: context.auth?.uid,
          employeeId,
          companyId,
        });
        return response;
      })
      .catch((err) => {
        if (err.message === 'Empleado no encontrado') {
          throw new functions.https.HttpsError('not-found', err.message);
        }
        throw err;
      });
  });
};

// Handler para generar el reporte de cobranza en PDF
export const generateCollectionReportHandler = async (data: any, context: functions.https.CallableContext) => {
  return withCallableRequestMetrics('onCall:generateCollectionReport', async (metrics) => {
    // Validar autenticación
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'Usuario no autenticado');
    }

    // Validar parámetros requeridos
    const { periodId, companyId } = data;
    if (!periodId || typeof periodId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'periodId es requerido y debe ser un string');
    }
    if (!companyId || typeof companyId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'companyId es requerido y debe ser un string');
    }

    try {
      // Obtener los datos del reporte
      const reportData = await getCollectionReportData(periodId, companyId);
      metrics.incrementReads();

      // Generar el PDF
      const pdfBuffer = await generateCollectionReportPDF(reportData);

      // Convertir el buffer a base64 para enviarlo en la respuesta
      const pdfBase64 = pdfBuffer.toString('base64');

      // Generar nombre del archivo
      const fileName = `reporte_cobranza_${reportData.company.name.replace(/\s+/g, '_')}_${dayjs(reportData.period.startDate).format('YYYY-MM-DD')}.pdf`;

      logAudit({
        functionName: 'generateCollectionReport',
        action: AuditAction.COLLECTION_REPORT_GENERATED,
        severity: 'INFO',
        userId: context.auth?.uid,
        companyId,
        resourceId: periodId,
      });
      return {
        success: true,
        pdf: pdfBase64,
        fileName: fileName,
        reportData: {
          companyName: reportData.company.name,
          periodRange: `${dayjs(reportData.period.startDate).format('D MMMM YYYY')} - ${dayjs(reportData.period.endDate).format('D MMMM YYYY')}`,
          totalFeesToCollect: reportData.summary.totalFeesToCollect,
          totalEmployees: reportData.summary.totalEmployees,
        }
      };
    } catch (error: any) {
      functions.logger.error('Error generating collection report', { error });
      throw new functions.https.HttpsError('internal', error.message || 'Error al generar el reporte');
    }
  });
}

// Wrappers que expone Firebase (onCall)
export const v1WageRequest = functions.https.onCall(v1WageRequestHandler);
export const v1HomeSummary = functions.https.onCall(v1HomeSummaryHandler);
export const v1WageRequestCancel = functions.https.onCall(v1WageRequestCancelHandler);
export const generateCollectionReport = functions.https.onCall(generateCollectionReportHandler);
