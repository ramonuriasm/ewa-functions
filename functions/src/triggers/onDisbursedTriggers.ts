import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';

const getStatusNotificationTitle = (status: string) => {
  switch (status) {
    case 'DISBURSED':
      return 'Retiro depositado';
    case 'REJECTED_BY_ADMIN':
    case 'REJECTED_BY_SYSTEM':
      return 'Retiro rechazado';
    default:
      return 'Retiro actualizado';
  }
};

const formatAmountCopy = (rawAmount: unknown) => {
  const amount = Number(rawAmount);
  if (Number.isFinite(amount)) {
    return `$${amount.toFixed(2)}`;
  }
  return String(rawAmount ?? '');
};

const getStatusNotificationBody = (status: string, amountText: string) => {
  switch (status) {
    case 'DISBURSED':
      return `Tu retiro de ${amountText} fue depositado.`;
    case 'REJECTED_BY_ADMIN':
      return `Tu retiro de ${amountText} fue rechazado por un administrador.`;
    case 'REJECTED_BY_SYSTEM':
      return `Tu retiro de ${amountText} fue rechazado por el sistema.`;
    case 'CANCELED':
      return `Tu retiro de ${amountText} fue cancelado.`;
    default:
      return `Tu retiro de ${amountText} cambió de estatus a: ${status}.`;
  }
};

// Cloud Function para transactions: maneja cambios de status a DISBURSED, REJECTED_BY_ADMIN o CANCELED
export const onTransactionDisbursed = functions.firestore
  .document('transactions/{transactionId}')
  .onUpdate(async (change, context) => {
    const beforeStatus = change.before.get('status');
    const afterStatus = change.after.get('status');
    const transaction = change.after.data();
    const transactionId = context.params.transactionId;
    const employeeId = transaction.employeeId;
    const companyId = transaction.companyId;
    const periodId = transaction.periodId;
    const timestamp = new Date().toISOString();
    const updatedBy = transaction.updatedBy ?? null;
    const createdBy = change.before.get('createdBy') ?? transaction.createdBy ?? null;
    const db = change.after.ref.firestore;

    // Manejar cuando la transacción es DISBURSED
    if (beforeStatus !== 'DISBURSED' && afterStatus === 'DISBURSED') {
      let totalAmount = parseFloat(transaction.amount);

      // Buscar transactions_fee relacionada para sumar su amount y actualizar su status
      const feeSnap = await db.collection('transactions_fees')
        .where('transactionId', '==', transactionId)
        .where('employeeId', '==', employeeId)
        .where('companyId', '==', companyId)
        .where('periodId', '==', periodId)
        .where('status', '==', 'PENDING')
        .limit(1)
        .get();
      if (!feeSnap.empty) {
        const feeDoc = feeSnap.docs[0];
        const feeAmount = parseFloat(feeDoc.get('amount') || 0);
        totalAmount += feeAmount;
        await feeDoc.ref.update({
          status: 'DISBURSED',
          updatedAt: timestamp,
          updatedBy
        });
      }

      // Buscar el documento de resumen
      const summarySnap = await db.collection('early_wage_summary')
        .where('employeeId', '==', employeeId)
        .where('periodId', '==', periodId)
        .limit(1)
        .get();
      if (!summarySnap.empty) {
        // Actualizar el campo periodTotalRequests sumando el amount
        const summaryDoc = summarySnap.docs[0];
        const prevTotal = parseFloat(summaryDoc.get('periodTotalRequests') || 0);
        await summaryDoc.ref.update({ periodTotalRequests: prevTotal + totalAmount });
      } else {
        // Crear el documento con periodTotalRequests igual al amount
        await db.collection('early_wage_summary').add({
          employeeId,
          periodId,
          periodTotalRequests: totalAmount
        });
      }
    }

    // Manejar cuando la transacción es REJECTED_BY_ADMIN
    if (beforeStatus !== 'REJECTED_BY_ADMIN' && afterStatus === 'REJECTED_BY_ADMIN') {
      const feeSnap = await db.collection('transactions_fees')
        .where('transactionId', '==', transactionId)
        .where('employeeId', '==', employeeId)
        .where('companyId', '==', companyId)
        .where('periodId', '==', periodId)
        .where('status', '==', 'PENDING')
        .limit(1)
        .get();
      if (!feeSnap.empty) {
        const feeDoc = feeSnap.docs[0];
        await feeDoc.ref.update({
          status: 'REJECTED_BY_ADMIN',
          updatedAt: timestamp,
          updatedBy
        });
      }
    }

    // Manejar cuando la transacción es CANCELED
    if (beforeStatus !== 'CANCELED' && afterStatus === 'CANCELED') {
      const feeSnap = await db.collection('transactions_fees')
        .where('transactionId', '==', transactionId)
        .where('employeeId', '==', employeeId)
        .where('companyId', '==', companyId)
        .where('periodId', '==', periodId)
        .where('status', '==', 'PENDING')
        .limit(1)
        .get();
      if (!feeSnap.empty) {
        const feeDoc = feeSnap.docs[0];
        await feeDoc.ref.update({
          status: 'CANCELED',
          updatedAt: timestamp,
          updatedBy
        });
      }
    }

    if (beforeStatus !== afterStatus) {
      const canceledByRequester =
        afterStatus === 'CANCELED' &&
        typeof updatedBy === 'string' &&
        typeof createdBy === 'string' &&
        updatedBy === createdBy;

      if (canceledByRequester) {
        return null;
      }

      const requestFcmToken = transaction?.requestFcmToken;
      if (typeof requestFcmToken === 'string' && requestFcmToken.trim().length > 0) {
        try {
          const normalizedStatus = String(afterStatus ?? '');
          const amountText = formatAmountCopy(transaction?.amount);
          await admin.messaging().send({
            token: requestFcmToken,
            notification: {
              title: getStatusNotificationTitle(normalizedStatus),
              body: getStatusNotificationBody(normalizedStatus, amountText),
            },
            data: {
              event: 'transaction_status_changed',
              refreshStatus: 'true',
              transactionId,
              status: normalizedStatus,
              amount: amountText,
            },
            android: {
              priority: 'high',
              notification: {
                channelId: 'ewa_updates',
              },
            },
            apns: {
              headers: {
                'apns-priority': '10',
                'apns-push-type': 'alert',
              },
              payload: {
                aps: {
                  sound: 'default',
                },
              },
            },
          });
        } catch (error) {
          functions.logger.error('Error sending silent push notification', {
            transactionId,
            error,
          });
        }
      }
    }

    return null;
  });
  