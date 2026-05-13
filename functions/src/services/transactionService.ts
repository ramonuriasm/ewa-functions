import admin from 'firebase-admin';
import type { firestore as Firestore } from 'firebase-admin';
import { Transaction } from '../models/Transaction';
/**
 * Busca si existe una transacción pendiente (REQUEST) para un empleado y empresa.
 * @param companyId string
 * @param employeeId string
 * @param periodId string
 * @param transaction Transacción de Firestore opcional. Si se provee, la lectura
 *                    participa en la transacción atómica (evita race conditions).
 * @returns La transacción pendiente o null
 */
export async function findPendingRequest(
  companyId: string,
  employeeId: string,
  periodId: string,
  transaction?: Firestore.Transaction,
): Promise<Transaction | null> {
  const query = admin.firestore()
    .collection('transactions')
    .where('status', '==', 'REQUEST')
    .where('companyId', '==', companyId)
    .where('employeeId', '==', employeeId)
    .where('periodId', '==', periodId)
    .limit(1);

  const transSnap = transaction ? await transaction.get(query) : await query.get();
  if (!transSnap.empty) {
    const doc = transSnap.docs[0];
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
  }
  return null;
}
