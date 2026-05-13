export interface BackofficeImportEmployee {
  sourceRow?: number;
  id?: string;
  rfc: string;
  email: string;
  nombreCompleto: string;
  salarioNeto: number;
  nss: string;
  clabe: string;
  isActive?: boolean;
  deactivationReason?: string;
}

export type BackofficeEmployeeImportValidationStatus =
  | 'OK_TO_CREATE'
  | 'BLOCKED_ACTIVE_IN_OTHER_COMPANY'
  | 'HAS_HISTORY_IN_OTHER_COMPANIES';

export interface BackofficeEmployeeHistoryItem {
  companyId: string;
  companyName: string;
  deactivationReason: string;
}

export interface BackofficeEmployeeImportValidationResult {
  row: number;
  rfc: string;
  status: BackofficeEmployeeImportValidationStatus;
  activeCompanyId?: string;
  activeCompanyName?: string;
  history?: BackofficeEmployeeHistoryItem[];
}

export interface BackofficeValidateEmployeesImportRequest {
  companyId: string;
  userId: string;
  employees: BackofficeImportEmployee[];
}

export interface BackofficeEmployee {
  id: string;
  rfc: string;
  email: string;
  nombreCompleto: string;
  salarioNeto: number;
  nss: string;
  clabe: string;
  companyId: string;
  isActive: boolean;
}

export interface BackofficeCompany {
  id: string;
  name: string;
  paymentFrequency: string;
  cutoffDays: number;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
  wageAccessPercentageLimit?: number;
  transactionFeeType?: string;
  transactionFeeAmount?: number;
  transactionFeePercentage?: number;
}

export interface BackofficePeriod {
  id: string;
  startDate: string;
  endDate: string;
  cutoffDate: string;
  isActive: boolean;
}

export interface BackofficePendingTransaction {
  id: string;
  employeeId: string;
  companyId: string;
  amount: number;
  status: string;
  periodId: string;
  createdAt: string;
}

export interface BackofficeTransactionFee {
  id: string;
  transactionId: string;
  transactionFeeType: string;
  transactionFeeAmount?: number;
  transactionFeePercentage?: number;
  amount: number;
  status: string;
}

export interface BackofficeUpdateTransactionStatusRequest {
  transactionId: string;
  userId: string;
  status: 'DISBURSED' | 'REJECTED_BY_ADMIN' | 'CANCELED';
  cancelationReason?: string;
}

export interface BackofficeSaveCompanyRequest {
  id?: string;
  userId: string;
  name: string;
  paymentFrequency: string;
  cutoffDays: number;
  isActive?: boolean;
  wageAccessPercentageLimit?: number;
  transactionFeeType: string;
  transactionFeeAmount?: number;
  transactionFeePercentage?: number;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
}

export interface BackofficeCompanyContactInfo {
  companyId: string;
  userId: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
}

export interface BackofficeSavePeriodInput {
  id?: string;
  startDate: string;
  endDate: string;
  cutoffDate: string;
  isActive?: boolean;
}

export interface BackofficeSavePeriodsRequest {
  companyId: string;
  userId: string;
  periods: BackofficeSavePeriodInput[];
}
