import { TransactionFeeType } from './TransactionFee';

export enum PaymentFrequencyType {
  WEEKLY = "WEEKLY",
  BIWEEKLY = "BIWEEKLY",
  MONTHLY = "MONTHLY"
}

export interface Company {
  id: string;
  name: string;
  createdAt: string;
  updatedAt?: string;
  createdBy: string;
  cutoffDays: number;
  isActive: boolean;
  paymentFrequency: PaymentFrequencyType;
  transactionFeeAmount: number;
  transactionFeePercentage: number;
  transactionFeeType: TransactionFeeType;
  wageAccessPercentageLimit: number;
}
