import * as admin from 'firebase-admin';
import { EarlyWageSummary } from '../models/EarlyWageSummary';
/**
 * Busca un EarlyWageSummary por employeeId y periodId y lo mapea al modelo.
 */
export async function findEarlyWageSummary(employeeId: string, periodId: string): Promise<EarlyWageSummary | null> {
  const db = admin.firestore();
  const summarySnap = await db.collection('early_wage_summary')
    .where('employeeId', '==', employeeId)
    .where('periodId', '==', periodId)
    .limit(1)
    .get();
  if (!summarySnap.empty) {
    const doc = summarySnap.docs[0];
    const data = doc.data();
    return {
      id: doc.id,
      employeeId: data.employeeId,
      periodId: data.periodId,
      periodTotalRequests: parseFloat(data.periodTotalRequests ?? 0),
    };
  }
  return null;
}
