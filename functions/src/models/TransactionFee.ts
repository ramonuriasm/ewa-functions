export enum TransactionFeeType {
  TRANSACTION_PERCENTAGE = "TRANSACTION_PERCENTAGE",
  FIXED_AMOUNT = "FIXED_AMOUNT"
}

export interface TransactionFee {
  id: string;
  transactionId: string;
  companyId: string;
  employeeId: string;
  amount: number;
  transactionFeeType: TransactionFeeType;
  periodId: string;
  status: 'PENDING' | 'DISBURSED' | 'CANCELED' | 'REJECTED_BY_SYSTEM' | 'REJECTED_BY_ADMIN';
  transactionFeeAmount: number;
  transactionFeePercentage: number;
  createdAt: string;
  createdBy: string;
  updatedAt?: string;
  updatedBy?: string;
}
