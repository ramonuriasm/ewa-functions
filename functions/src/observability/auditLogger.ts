import { logger } from 'firebase-functions/v1';

export type AuditSeverity = 'INFO' | 'WARN' | 'HIGH' | 'CRITICAL';

export enum AuditAction {
  // Employee-facing — state changes
  WAGE_REQUEST_CREATED = 'WAGE_REQUEST_CREATED',
  WAGE_REQUEST_CANCELED = 'WAGE_REQUEST_CANCELED',
  WAGE_REQUEST_REJECTED_AMOUNT_EXCEEDED = 'WAGE_REQUEST_REJECTED_AMOUNT_EXCEEDED',
  COLLECTION_REPORT_GENERATED = 'COLLECTION_REPORT_GENERATED',
  // Employee-facing — anomalies
  CONCURRENT_REQUEST_BLOCKED = 'CONCURRENT_REQUEST_BLOCKED',
  CANCEL_OUTSIDE_WINDOW = 'CANCEL_OUTSIDE_WINDOW',
  WAGE_REQUEST_RATE_LIMITED = 'WAGE_REQUEST_RATE_LIMITED',
  // Employee-facing — read
  EMPLOYEE_STATUS_CHECKED = 'EMPLOYEE_STATUS_CHECKED',
  PERIOD_MOVEMENTS_ACCESSED = 'PERIOD_MOVEMENTS_ACCESSED',
  HOME_SUMMARY_ACCESSED = 'HOME_SUMMARY_ACCESSED',
  // Integrity checks
  INTEGRITY_SUMMARY_MISMATCH = 'INTEGRITY_SUMMARY_MISMATCH',
  INTEGRITY_TRANSACTION_OUT_OF_PERIOD = 'INTEGRITY_TRANSACTION_OUT_OF_PERIOD',
  INTEGRITY_EMPLOYEE_MULTI_COMPANY = 'INTEGRITY_EMPLOYEE_MULTI_COMPANY',
  // Backoffice — read
  BACKOFFICE_PENDING_TRANSACTIONS_LISTED = 'BACKOFFICE_PENDING_TRANSACTIONS_LISTED',
  BACKOFFICE_EMPLOYEES_LISTED = 'BACKOFFICE_EMPLOYEES_LISTED',
  BACKOFFICE_COMPANIES_LISTED = 'BACKOFFICE_COMPANIES_LISTED',
  BACKOFFICE_PERIODS_LISTED = 'BACKOFFICE_PERIODS_LISTED',
  BACKOFFICE_EMPLOYEES_IMPORT_VALIDATED = 'BACKOFFICE_EMPLOYEES_IMPORT_VALIDATED',
  BACKOFFICE_COMPANY_CONTACT_INFO_ACCESSED = 'BACKOFFICE_COMPANY_CONTACT_INFO_ACCESSED',
  BACKOFFICE_COLLECTION_REPORT_GENERATED = 'BACKOFFICE_COLLECTION_REPORT_GENERATED',
  // Backoffice — writes
  BACKOFFICE_EMPLOYEES_IMPORTED = 'BACKOFFICE_EMPLOYEES_IMPORTED',
  BACKOFFICE_TRANSACTION_STATUS_UPDATED = 'BACKOFFICE_TRANSACTION_STATUS_UPDATED',
  BACKOFFICE_COMPANY_SAVED = 'BACKOFFICE_COMPANY_SAVED',
  BACKOFFICE_COMPANY_CONTACT_INFO_UPDATED = 'BACKOFFICE_COMPANY_CONTACT_INFO_UPDATED',
  BACKOFFICE_PERIODS_SAVED = 'BACKOFFICE_PERIODS_SAVED',
  BACKOFFICE_PERIOD_DEACTIVATED = 'BACKOFFICE_PERIOD_DEACTIVATED',
}

export interface AuditEntry {
  functionName: string;
  action: AuditAction;
  severity: AuditSeverity;
  userId?: string;
  employeeId?: string;
  companyId?: string;
  resourceId?: string;
  details?: Record<string, unknown>;
}

export function logAudit(entry: AuditEntry): void {
  const payload = {
    event: 'audit',
    timestamp: new Date().toISOString(),
    source: 'functions',
    ...entry,
  };
  const line = JSON.stringify(payload);
  switch (entry.severity) {
    case 'CRITICAL':
    case 'HIGH':
      logger.error(line);
      break;
    case 'WARN':
      logger.warn(line);
      break;
    default:
      logger.info(line);
  }
}

export function logAnomaly(
  functionName: string,
  action: AuditAction,
  details: Record<string, unknown> & {
    userId?: string;
    employeeId?: string;
    companyId?: string;
    resourceId?: string;
  },
): void {
  const { userId, employeeId, companyId, resourceId, ...rest } = details;
  logAudit({
    functionName,
    action,
    severity: 'HIGH',
    userId,
    employeeId,
    companyId,
    resourceId,
    details: Object.keys(rest).length > 0 ? rest : undefined,
  });
}
