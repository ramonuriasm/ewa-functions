export interface CompanyPeriod {
  id: string;
  companyId: string;
  startDate: string;
  endDate: string;
  cutoffDate: string;
  createdAt: string;
  updatedAt?: string;
  isActive: boolean;
  isCutoff?: boolean; // Campo calculado, no persistente
}
