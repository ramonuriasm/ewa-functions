/**
 * Calcula el importe de la comisión para una transacción.
 *
 * @param amount        - Monto del adelanto solicitado.
 * @param feeType       - Tipo de comisión: 'FIXED_AMOUNT' | 'TRANSACTION_PERCENTAGE' | null.
 * @param fixedAmount   - Monto fijo de comisión (usado cuando feeType === 'FIXED_AMOUNT').
 * @param percentage    - Porcentaje de comisión (usado cuando feeType === 'TRANSACTION_PERCENTAGE').
 * @returns El importe de la comisión, o 0 si no aplica.
 */
export function calculateTransactionFee(params: {
  amount: number;
  feeType: string | null;
  fixedAmount: number | null;
  percentage: number | null;
}): number {
  const { amount, feeType, fixedAmount, percentage } = params;

  if (feeType === 'FIXED_AMOUNT') {
    return fixedAmount ?? 0;
  }
  if (feeType === 'TRANSACTION_PERCENTAGE') {
    return (amount * (percentage ?? 0)) / 100;
  }
  return 0;
}
