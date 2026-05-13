import * as admin from 'firebase-admin';
import { Company } from '../models/Company';
import { CompanyPeriod } from '../models/CompanyPeriod';
import { Transaction } from '../models/Transaction';
import { TransactionFee, TransactionFeeType } from '../models/TransactionFee';
import { Employee } from '../models/Employee';
import { findActiveCompanyById } from './companyService';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';

dayjs.extend(utc);
dayjs.extend(timezone);

const DEFAULT_TZ = process.env.DEFAULT_TZ || 'America/Mazatlan';

export interface EmployeeReportData {
  rfc: string;
  nombreCompleto: string;
  transactionsByStatus: {
    REQUEST: number;
    DISBURSED: number;
    CANCELED: number;
    REJECTED_BY_SYSTEM: number;
    REJECTED_BY_ADMIN: number;
  };
  totalDisbursedAmount: number;
  totalFees: number;
}

export interface CollectionReportData {
  company: Company;
  period: CompanyPeriod;
  generatedAt: string;
  employees: EmployeeReportData[];
  summary: {
    totalEmployees: number;
    transactionsByStatus: {
      REQUEST: number;
      DISBURSED: number;
      CANCELED: number;
      REJECTED_BY_SYSTEM: number;
      REJECTED_BY_ADMIN: number;
    };
    totalDisbursedAmount: number;
    totalFeesToCollect: number;
  };
}

/**
 * Obtiene todos los datos necesarios para generar el reporte de cobranza
 * @param periodId ID del periodo
 * @param companyId ID de la compañía
 * @returns Datos completos del reporte
 */
export async function getCollectionReportData(
  periodId: string,
  companyId: string
): Promise<CollectionReportData> {
  // 1. Obtener la compañía
  const company = await findActiveCompanyById(companyId);

  // 2. Obtener el periodo
  const db = admin.firestore();
  const periodDoc = await db.collection('companies_periods').doc(periodId).get();
  if (!periodDoc.exists) {
    throw new Error('Periodo no encontrado');
  }
  const periodData = periodDoc.data()!;
  const period: CompanyPeriod = {
    id: periodDoc.id,
    companyId: periodData.companyId,
    startDate: periodData.startDate,
    endDate: periodData.endDate,
    cutoffDate: periodData.cutoffDate,
    createdAt: periodData.createdAt?.toDate ? periodData.createdAt.toDate().toISOString() : periodData.createdAt,
    updatedAt: periodData.updatedAt?.toDate ? periodData.updatedAt.toDate().toISOString() : periodData.updatedAt,
    isActive: periodData.isActive,
  };

  // Validar que el periodo pertenece a la compañía
  if (period.companyId !== companyId) {
    throw new Error('El periodo no pertenece a la compañía especificada');
  }

  // 3. Obtener todas las transacciones del periodo
  const transactionsSnap = await db
    .collection('transactions')
    .where('periodId', '==', periodId)
    .where('companyId', '==', companyId)
    .get();

  const transactions: Transaction[] = transactionsSnap.docs.map(doc => {
    const data = doc.data();
    return {
      id: doc.id,
      employeeId: data.employeeId,
      companyId: data.companyId,
      periodId: data.periodId,
      amount: parseFloat(data.amount),
      status: data.status,
      createdAt: data.createdAt,
      createdBy: data.createdBy,
      updatedAt: data.updatedAt,
      updatedBy: data.updatedBy,
    };
  });

  // 4. Obtener todos los fees del periodo
  const feesSnap = await db
    .collection('transactions_fees')
    .where('periodId', '==', periodId)
    .where('companyId', '==', companyId)
    .get();

  const fees: TransactionFee[] = feesSnap.docs.map(doc => {
    const data = doc.data();
    const amount = typeof data.amount === 'string' ? parseFloat(data.amount) : (data.amount || 0);
    const transactionFeeAmount = typeof data.transactionFeeAmount === 'string' ? parseFloat(data.transactionFeeAmount) : (data.transactionFeeAmount || 0);
    const transactionFeePercentage = typeof data.transactionFeePercentage === 'string' ? parseFloat(data.transactionFeePercentage) : (data.transactionFeePercentage || 0);
    
    return {
      id: doc.id,
      transactionId: data.transactionId,
      companyId: data.companyId,
      employeeId: data.employeeId,
      amount: amount,
      transactionFeeType: data.transactionFeeType,
      periodId: data.periodId,
      status: data.status,
      transactionFeeAmount: transactionFeeAmount,
      transactionFeePercentage: transactionFeePercentage,
      createdAt: data.createdAt,
      createdBy: data.createdBy,
      updatedAt: data.updatedAt,
      updatedBy: data.updatedBy,
    };
  });

  // 5. Obtener todos los empleados únicos involucrados
  const employeeIds = [...new Set(transactions.map(t => t.employeeId))];
  const employeesData: { [key: string]: Employee } = {};

  // Obtener todos los empleados en paralelo (optimizado para hasta 400+ empleados)
  // Usa búsqueda directa por ID sin necesidad de FieldPath
  const employeePromises = employeeIds.map(id => 
    db.collection('employees').doc(id).get()
  );
  const employeeDocs = await Promise.all(employeePromises);

  employeeDocs.forEach(doc => {
    if (doc.exists) {
      const data = doc.data()!;
      employeesData[doc.id] = {
        id: doc.id,
        nombreCompleto: data.nombreCompleto,
        email: data.email,
        isActive: data.isActive,
        salarioNeto: data.salarioNeto,
        companyId: data.companyId,
        rfc: data.rfc,
        nss: data.nss,
      };
    }
  });

  // 6. Agrupar datos por empleado
  const employeeReports: EmployeeReportData[] = [];
  const employeesWithTransactions = new Set<string>();

  for (const employeeId of employeeIds) {
    const employee = employeesData[employeeId];
    if (!employee) continue;

    const employeeTransactions = transactions.filter(t => t.employeeId === employeeId);
    const employeeFees = fees.filter(f => f.employeeId === employeeId);

    // Contar transacciones por estado
    const transactionsByStatus = {
      REQUEST: 0,
      DISBURSED: 0,
      CANCELED: 0,
      REJECTED_BY_SYSTEM: 0,
      REJECTED_BY_ADMIN: 0,
    };
    employeeTransactions.forEach(t => {
      transactionsByStatus[t.status]++;
    });

    // Calcular total desembolsado (solo DISBURSED)
    const totalDisbursedAmount = employeeTransactions
      .filter(t => t.status === 'DISBURSED')
      .reduce((sum, t) => sum + t.amount, 0);

    // Calcular total de fees (solo DISBURSED)
    const totalFees = employeeFees
      .filter(f => f.status === 'DISBURSED')
      .reduce((sum, f) => sum + f.amount, 0);

    // Solo incluir empleados que hicieron solicitudes
    if (employeeTransactions.length > 0) {
      employeesWithTransactions.add(employeeId);
      employeeReports.push({
        rfc: employee.rfc || 'N/A',
        nombreCompleto: employee.nombreCompleto,
        transactionsByStatus,
        totalDisbursedAmount,
        totalFees,
      });
    }
  }

  // 7. Calcular resumen
  const summary = {
    totalEmployees: employeesWithTransactions.size,
    transactionsByStatus: {
      REQUEST: 0,
      DISBURSED: 0,
      CANCELED: 0,
      REJECTED_BY_SYSTEM: 0,
      REJECTED_BY_ADMIN: 0,
    },
    totalDisbursedAmount: 0,
    totalFeesToCollect: 0,
  };

  transactions.forEach(t => {
    summary.transactionsByStatus[t.status]++;
    if (t.status === 'DISBURSED') {
      summary.totalDisbursedAmount += t.amount;
    }
  });

  fees.forEach(f => {
    if (f.status === 'DISBURSED') {
      summary.totalFeesToCollect += f.amount;
    }
  });

  // Ordenar empleados alfabéticamente por nombre
  employeeReports.sort((a, b) => a.nombreCompleto.localeCompare(b.nombreCompleto));

  return {
    company,
    period,
    generatedAt: dayjs().tz(DEFAULT_TZ).format(),
    employees: employeeReports,
    summary,
  };
}
