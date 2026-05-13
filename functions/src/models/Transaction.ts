export interface Transaction {
  id: string;
  employeeId: string;
  companyId: string;
  periodId: string;
  amount: number;
  status: 'REQUEST' | 'DISBURSED' | 'CANCELED' | 'REJECTED_BY_SYSTEM' | 'REJECTED_BY_ADMIN';
  createdAt: string;
  createdBy: string;
  requestFcmToken?: string;
  updatedAt?: string;
  updatedBy?: string;
}